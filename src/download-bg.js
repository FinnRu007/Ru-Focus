/* ============================================================
   Download: Verbindung zum Hilfsprogramm (Native Messaging)
   ------------------------------------------------------------
   Läuft im Service-Worker. Pro Download eine eigene Verbindung;
   solange sie offen ist, hält Chrome den Service-Worker wach.
   Es läuft höchstens ein Download pro Video und Format.
   ============================================================ */

const DL_HOST = "de.ruservices.focus_downloader";
const DL_ID = /^[A-Za-z0-9_-]{11}$/;
const dlJobs = new Map(); // "id:format" -> { state, port }

function dlErrorText(message) {
  const m = String(message || "");
  if (/not found|forbidden/i.test(m)) {
    return "Hilfsprogramm fehlt. Bitte helper/install.bat ausführen.";
  }
  return "Hilfsprogramm unerwartet beendet." + (m ? " (" + m + ")" : "");
}

function dlPublish(job) {
  const msg = { type: "dl-state", job: job.state };
  chrome.runtime.sendMessage(msg).catch(() => {}); // Popup, falls offen
  chrome.tabs
    .query({ url: "*://*.youtube.com/*" })
    .then((tabs) =>
      tabs.forEach((t) => chrome.tabs.sendMessage(t.id, msg).catch(() => {}))
    )
    .catch(() => {});
}

async function dlStart(videoId, format) {
  if (!DL_ID.test(videoId || "") || !["mp3", "mp4"].includes(format)) {
    return { ok: false };
  }
  const key = videoId + ":" + format;
  const running = dlJobs.get(key);
  if (running && running.port) return { ok: true };

  const job = { state: { videoId, format, status: "start" }, port: null };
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
  job.cancel = () => finish({ status: "cancelled" });

  job.port.onMessage.addListener((m) => {
    if (!job.port || !m) return;
    if (m.status === "done" || m.status === "error") {
      finish(m);
    } else {
      Object.assign(job.state, m);
      dlPublish(job);
    }
  });
  job.port.onDisconnect.addListener(() => {
    const err = chrome.runtime.lastError;
    finish({ status: "error", error: dlErrorText(err && err.message) });
  });

  dlPublish(job);
  const s = await chrome.storage.sync.get({
    mp3Quality: YTSD_DEFAULTS.mp3Quality,
    mp4Quality: YTSD_DEFAULTS.mp4Quality
  });
  if (job.port) {
    job.port.postMessage({
      action: "download",
      videoId,
      format,
      quality: format === "mp3" ? s.mp3Quality : s.mp4Quality
    });
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.type === "dl-start") {
    dlStart(msg.videoId, msg.format).then(sendResponse, (e) =>
      sendResponse({ ok: false, error: String(e) })
    );
    return true;
  }
  if (msg.type === "dl-cancel") {
    const job = dlJobs.get(msg.videoId + ":" + msg.format);
    if (job && job.port) job.cancel();
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === "dl-query") {
    sendResponse({
      jobs: [...dlJobs.values()]
        .map((j) => j.state)
        .filter((j) => j.videoId === msg.videoId)
    });
    return;
  }
  if (msg.type === "dl-check") {
    chrome.runtime.sendNativeMessage(DL_HOST, { action: "check" }, (res) => {
      const err = chrome.runtime.lastError;
      sendResponse(err ? { ok: false, error: dlErrorText(err.message) } : res);
    });
    return true;
  }
});
