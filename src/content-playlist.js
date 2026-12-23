/* ============================================================
   Playlist-Download
   ------------------------------------------------------------
   Ergänzt das Drei-Punkte-Menü einer Playlist um "Playlist als
   MP3/MP4" und zeigt den Fortschritt unten rechts an.
   ============================================================ */

(function () {
  "use strict";

  var enabled = false;
  var toast = null;
  var shownJob = null;

  function send(msg, cb) {
    try {
      chrome.runtime.sendMessage(msg, function (res) {
        var err = chrome.runtime.lastError;
        if (cb) cb(err ? null : res);
      });
    } catch (e) {
      show({ status: "error", error: "Bitte die YouTube-Seite neu laden." });
    }
  }

  function listId() {
    var id = new URLSearchParams(location.search).get("list");
    return /^[A-Za-z0-9_-]{2,100}$/.test(id || "") ? id : null;
  }

  /* ---------- Starten ---------- */

  // Mixe (RD…), "Später ansehen" und "Gelikte Videos" gibt es nur im eigenen
  // Konto bzw. in dieser Zusammenstellung. Dafür die sichtbaren Videos nehmen.
  function visibleVideos() {
    var root =
      location.pathname === "/playlist"
        ? "ytd-browse[page-subtype='playlist']"
        : "ytd-playlist-panel-renderer";
    var ids = [];
    document.querySelectorAll(root + " a[href*='/watch?']").forEach(function (a) {
      var url = new URL(a.href);
      var v = url.searchParams.get("v");
      if (
        /^[A-Za-z0-9_-]{11}$/.test(v || "") &&
        url.searchParams.get("list") === listId() &&
        ids.indexOf(v) === -1
      ) {
        ids.push(v);
      }
    });
    return ids.slice(0, 200);
  }

  function playlistTitle() {
    var el = document.querySelector(
      location.pathname === "/playlist"
        ? "ytd-browse[page-subtype='playlist'] h1"
        : "ytd-playlist-panel-renderer #header-description h3, ytd-playlist-panel-renderer h3"
    );
    return (el && el.textContent.trim().replace(/\s+/g, " ")) || "Playlist " + listId();
  }

  function start(format) {
    var id = listId();
    if (!id) return;
    var msg = { type: "dl-start", listId: id, format: format };
    if (/^(RD|WL$|LL$|LM$)/.test(id)) {
      msg.videoIds = visibleVideos();
      msg.title = playlistTitle();
      if (!msg.videoIds.length) {
        show({ status: "error", error: "Keine Videos in der Playlist gefunden." });
        return;
      }
    }
    show({ listId: id, format: format, status: "start" });
    send(msg);
  }

  /* ---------- Einträge im Menü ---------- */

  var ICON =
    "M12 3a1 1 0 0 1 1 1v8.6l2.8-2.8a1 1 0 1 1 1.4 1.4l-4.5 4.5a1 1 0 0 1-1.4 0" +
    "l-4.5-4.5a1 1 0 1 1 1.4-1.4l2.8 2.8V4a1 1 0 0 1 1-1ZM5 19h14a1 1 0 1 1 0 2H5a1 1 0 1 1 0-2Z";

  function menuEntry(format) {
    var b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", ICON);
    svg.appendChild(path);
    b.appendChild(svg);
    b.appendChild(document.createTextNode("Playlist als " + format.toUpperCase()));
    b.addEventListener("click", function (e) {
      e.stopPropagation();
      start(format);
      removeEntries();
      // Klick ins Leere schließt das YouTube-Menü.
      document.body.click();
    });
    return b;
  }

  function removeEntries() {
    document.querySelectorAll(".ytsd-pl-menu").forEach(function (el) {
      el.remove();
    });
  }

  function openMenu() {
    var found = null;
    document
      .querySelectorAll("tp-yt-iron-dropdown, ytd-menu-popup-renderer, yt-sheet-view-model")
      .forEach(function (el) {
        if (el.getClientRects().length && el.offsetHeight > 0) found = el;
      });
    return found;
  }

  function addEntries(tries) {
    var menu = openMenu();
    if (!menu) {
      if (tries > 0) setTimeout(addEntries, 60, tries - 1);
      return;
    }
    removeEntries();
    var list =
      menu.querySelector("tp-yt-paper-listbox, yt-list-view-model, [role='menu'], [role='listbox']") ||
      menu;
    var wrap = document.createElement("div");
    wrap.className = "ytsd-pl-menu";
    wrap.appendChild(menuEntry("mp3"));
    wrap.appendChild(menuEntry("mp4"));
    list.appendChild(wrap);
    // YouTube legt die Menühöhe beim Öffnen fest, also für die neuen Zeilen öffnen.
    for (var el = list; el && el !== document.body; el = el.parentElement) {
      if (el.style.maxHeight) el.style.maxHeight = "none";
      if (el === menu) break;
    }
    window.dispatchEvent(new Event("resize"));
  }

  // YouTube nutzt dasselbe Popup für viele Menüs. Deshalb zählt, wo geklickt wurde.
  document.addEventListener(
    "click",
    function (e) {
      if (!e.target.closest || e.target.closest(".ytsd-pl-menu")) return;
      removeEntries();
      if (!enabled || !listId()) return;
      var area = e.target.closest(
        "ytd-playlist-panel-renderer, ytd-playlist-header-renderer, yt-page-header-renderer"
      );
      var item = e.target.closest(
        "ytd-playlist-panel-video-renderer, yt-lockup-view-model, ytd-playlist-video-renderer"
      );
      if (area && !item && e.target.closest("button, yt-icon-button")) {
        setTimeout(addEntries, 60, 20);
      }
    },
    true
  );

  /* ---------- Fortschritt ---------- */

  function active(job) {
    return ["start", "progress", "convert"].indexOf(job.status) !== -1;
  }

  function show(job) {
    shownJob = job;
    if (!toast) {
      toast = document.createElement("div");
      toast.className = "ytsd-pl-toast";
      toast.setAttribute("role", "status");
      toast.appendChild(document.createElement("span"));
      var b = document.createElement("button");
      b.type = "button";
      b.addEventListener("click", function () {
        if (active(shownJob)) {
          send({ type: "dl-cancel", listId: shownJob.listId, format: shownJob.format });
        } else {
          toast.remove();
          toast = null;
        }
      });
      toast.appendChild(b);
      document.body.appendChild(toast);
    }
    var name = "Playlist " + String(job.format || "").toUpperCase();
    var pos = job.item
      ? ": Titel " + job.item + (job.total ? " von " + job.total : "")
      : "";
    var text = {
      start: name + " startet …",
      progress: name + pos + " (" + Math.floor(job.percent || 0) + " %" +
        (job.size ? " von " + YTSD_SIZE(job.size) : "") + ")",
      convert: name + pos + " wird erstellt …",
      done:
        (job.count || !job.skipped
          ? "Fertig: " + job.count + " Titel in " + job.file
          : "Alle Titel sind schon da: " + job.file) +
        (job.count && job.skipped ? ". Schon vorhanden: " + job.skipped : "") +
        (job.failed ? ". Nicht verfügbar: " + job.failed : ""),
      error: job.error,
      cancelled: "Playlist-Download abgebrochen. Fertige Titel bleiben erhalten."
    }[job.status];
    toast.firstChild.textContent = text;
    toast.lastChild.textContent = active(job) ? "Abbrechen" : "Schließen";
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg) return;
    if (msg.type === "dl-state" && msg.job.listId) show(msg.job);
    if (msg.type === "dl-playlist") {
      start(msg.format);
      sendResponse({ ok: true });
    }
  });

  // Nach einem Neuladen der Seite einen laufenden Download wieder anzeigen.
  send({ type: "dl-query-lists" }, function (res) {
    if (res && res.jobs.length) show(res.jobs[res.jobs.length - 1]);
  });

  chrome.storage.sync.get({ showDownload: YTSD_DEFAULTS.showDownload }, function (r) {
    enabled = !!r.showDownload;
  });
  chrome.storage.onChanged.addListener(function (c, area) {
    if (area === "sync" && c.showDownload) enabled = !!c.showDownload.newValue;
  });

  var st = document.createElement("style");
  st.textContent =
    ".ytsd-pl-menu button{display:flex;align-items:center;gap:16px;width:100%;min-height:40px;" +
    "padding:0 16px;border:0;background:none;cursor:pointer;text-align:left;white-space:nowrap;" +
    "font:400 14px/20px Roboto,Arial,sans-serif;color:#0f0f0f}" +
    "html[dark] .ytsd-pl-menu button{color:#f1f1f1}" +
    ".ytsd-pl-menu button:hover,.ytsd-pl-menu button:focus-visible{" +
    "background:rgba(128,128,128,.2);outline:none}" +
    ".ytsd-pl-menu svg{width:24px;height:24px;fill:currentColor;flex:none}" +
    ".ytsd-pl-toast{position:fixed;right:24px;bottom:24px;z-index:99999;display:flex;" +
    "align-items:center;gap:16px;max-width:420px;padding:12px 16px;border-radius:12px;" +
    "background:#212121;color:#fff;font:400 14px/20px Roboto,Arial,sans-serif;" +
    "box-shadow:0 4px 16px rgba(0,0,0,.35)}" +
    ".ytsd-pl-toast span{overflow-wrap:anywhere}" +
    ".ytsd-pl-toast button{flex:none;border:0;background:none;cursor:pointer;padding:6px;" +
    "font:500 14px Roboto,Arial,sans-serif;color:#8ab4ff}";
  (document.head || document.documentElement).appendChild(st);
})();
