/* ============================================================
   Download: Verbindung zum Hilfsprogramm (Native Messaging)
   ------------------------------------------------------------
   Läuft im Service-Worker. Pro Download eine eigene Verbindung;
   solange sie offen ist, hält Chrome den Service-Worker wach.
   Es läuft höchstens ein Download pro Video und Format.
   ============================================================ */

const DL_HOST = "de.ruservices.focus_downloader";
const DL_ID = /^[A-Za-z0-9_-]{11}$/;
const DL_LIST = /^[A-Za-z0-9_-]{2,100}$/;
const dlJobs = new Map(); // "id:format" oder "list:id:format" -> { state, port }

function dlKey(msg) {
  return (msg.listId ? "list:" + msg.listId : msg.videoId) + ":" + msg.format;
}

function dlErrorText(message) {
  const m = String(message || "");
  if (/not found|forbidden/i.test(m)) {
    return "Hilfsprogramm fehlt. Bitte helper/install.bat ausführen.";
  }
  return "Hilfsprogramm unerwartet beendet." + (m ? " (" + m + ")" : "");
}

// Prozentzahl auf dem Erweiterungssymbol, direkt neben Chromes Download-Symbol.
function dlBadge() {
  const running = [...dlJobs.values()].filter((j) => j.port).pop();
  const s = running && running.state;
  const text = !s ? "" : s.status === "progress" ? Math.floor(s.percent || 0) + "%" : "…";
  chrome.action.setBadgeBackgroundColor({ color: "#2a4ce0" });
  chrome.action.setBadgeText({ text });
}

// Chrome lehnt manche Zeichen in Dateinamen ab (z. B. ~ oder unsichtbare in Emojis).
function dlSafeName(name) {
  return name
    .split("/")
    .map((part) => part.replace(/[\p{Cc}\p{Cf}~"*:<>?\\|]/gu, "_").replace(/^[\s.]+|[\s.]+$/g, "") || "_")
    .join("/");
}

// Datei vom Hilfsprogramm abholen: So steht sie in Chromes Download-Bereich.
async function dlFetchFile(job, m) {
  try {
    job.downloadId = await chrome.downloads.download({
      url: m.url,
      filename: "YouTube/" + dlSafeName(m.name),
      conflictAction: "overwrite",
      saveAs: false
    });
    if (!job.port) chrome.downloads.cancel(job.downloadId);
  } catch (e) {
    // Dann legt das Hilfsprogramm die Datei selbst in den Download-Ordner.
    console.debug("[YTSD] Chrome-Download:", e);
  }
}

// Echter Speicherort laut Chrome, sobald der letzte Download abgeschlossen ist.
async function dlRealPath(job, m) {
  for (let i = 0; job.downloadId !== undefined && i < 25; i++) {
    const [item] = await chrome.downloads.search({ id: job.downloadId });
    if (!item || item.state === "interrupted") break;
    if (item.state === "complete") {
      m.file = job.state.listId ? item.filename.replace(/[\\/][^\\/]*$/, "") : item.filename;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return m;
}

function dlPublish(job) {
  dlBadge();
  const msg = { type: "dl-state", job: job.state };
  if (job.tabId !== undefined) {
    // Playlist: nur der Tab, in dem sie gestartet wurde, zeigt den Fortschritt.
    chrome.tabs.sendMessage(job.tabId, msg).catch(() => {});
    return;
  }
  chrome.runtime.sendMessage(msg).catch(() => {}); // Popup, falls offen
  chrome.tabs
    .query({ url: "*://*.youtube.com/*" })
    .then((tabs) =>
      tabs.forEach((t) => chrome.tabs.sendMessage(t.id, msg).catch(() => {}))
    )
    .catch(() => {});
}

async function dlStart(msg, tabId) {
  const { videoId, listId, format } = msg;
  const valid = listId ? DL_LIST.test(listId) : DL_ID.test(videoId || "");
  if (!valid || !["mp3", "mp4"].includes(format)) return { ok: false };
  const key = dlKey(msg);
  const running = dlJobs.get(key);
  if (running && running.port) return { ok: true };

  const job = { state: { videoId, listId, format, status: "start" }, port: null };
  if (listId) job.tabId = tabId;
  dlJobs.set(key, job);
  job.port = chrome.runtime.connectNative(DL_HOST);

  const finish = (patch) => {
    if (!job.port) return;
    const port = job.port;
    job.port = null;
    Object.assign(job.state, patch);
    dlPublish(job);
    port.disconnect();
  };
  job.cancel = () => {
    finish({ status: "cancelled" });
    if (job.downloadId !== undefined) chrome.downloads.cancel(job.downloadId).catch(() => {});
  };

  job.port.onMessage.addListener((m) => {
    if (!job.port || !m) return;
    if (listId && m.error === "Ungültige Anfrage.") {
      m.error = "Hilfsprogramm ist veraltet. Bitte helper/install.bat erneut ausführen.";
    }
    if (m.status === "file") {
      dlFetchFile(job, m);
    } else if (m.status === "done") {
      job.finishing = true; // das Hilfsprogramm beendet sich jetzt von selbst
      dlRealPath(job, m).then(finish);
    } else if (m.status === "error" || m.status === "cancelled") {
      finish(m);
    } else {
      Object.assign(job.state, m);
      dlPublish(job);
    }
  });
  job.port.onDisconnect.addListener(() => {
    const err = chrome.runtime.lastError;
    if (job.finishing) return;
    finish({ status: "error", error: dlErrorText(err && err.message) });
  });

  dlPublish(job);
  const s = await chrome.storage.sync.get({
    mp3Quality: YTSD_DEFAULTS.mp3Quality,
    mp4Quality: YTSD_DEFAULTS.mp4Quality
  });
  if (job.port) {
    job.port.postMessage({
      action: listId ? "playlist" : "download",
      videoId,
      listId,
      videoIds: msg.videoIds,
      title: msg.title,
      format,
      quality: format === "mp3" ? s.mp3Quality : s.mp4Quality
    });
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "dl-start") {
    dlStart(msg, sender.tab && sender.tab.id).then(sendResponse, (e) =>
      sendResponse({ ok: false, error: String(e) })
    );
    return true;
  }
  if (msg.type === "dl-cancel") {
    const job = dlJobs.get(dlKey(msg));
    if (job && job.port) job.cancel();
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === "dl-query") {
    sendResponse({
      jobs: [...dlJobs.values()]
        .map((j) => j.state)
        .filter((j) => !j.listId && j.videoId === msg.videoId)
    });
    return;
  }
  if (msg.type === "dl-query-lists") {
    const jobs = [...dlJobs.values()].filter(
      (j) => j.port && j.state.listId && sender.tab && j.tabId === sender.tab.id
    );
    sendResponse({ jobs: jobs.map((j) => j.state) });
    return;
  }
  if (msg.type === "dl-check") {
    chrome.runtime.sendNativeMessage(DL_HOST, { action: "check" }, (res) => {
      const err = chrome.runtime.lastError;
      if (err) sendResponse({ ok: false, error: dlErrorText(err.message) });
      else if (res.api !== 2) {
        sendResponse({ error: "Hilfsprogramm ist veraltet. Bitte helper/install.bat erneut ausführen." });
      } else sendResponse(res);
    });
    return true;
  }
});
