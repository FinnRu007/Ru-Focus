/* ============================================================
   Download-Knöpfe (MP3 / MP4) unter dem Video
   ------------------------------------------------------------
   Klick startet den Download, zweiter Klick bricht ihn ab.
   ============================================================ */

(function () {
  "use strict";

  var enabled = false;
  var shownFor = null;
  var box = null;
  var buttons = {};
  var jobs = {}; // format -> Zustand des aktuellen Videos

  function videoId() {
    if (location.pathname !== "/watch") return null;
    var v = new URLSearchParams(location.search).get("v");
    return /^[A-Za-z0-9_-]{11}$/.test(v || "") ? v : null;
  }

  function active(job) {
    return !!job && ["start", "progress", "convert"].indexOf(job.status) !== -1;
  }

  function send(msg, cb) {
    try {
      chrome.runtime.sendMessage(msg, function (res) {
        var err = chrome.runtime.lastError;
        if (cb) cb(err ? null : res);
      });
    } catch (e) {
      // Nach einem Neuladen der Erweiterung ist dieser Tab veraltet.
      if (box) box.title = "Bitte die YouTube-Seite neu laden.";
    }
  }

  function build() {
    box = document.createElement("div");
    box.className = "ytsd-dl";
    ["mp3", "mp4"].forEach(function (format) {
      var b = document.createElement("button");
      b.type = "button";
      b.addEventListener("click", function () {
        var v = videoId();
        if (!v) return;
        var type = active(jobs[format]) ? "dl-cancel" : "dl-start";
        send({ type: type, videoId: v, format: format });
      });
      buttons[format] = b;
      box.appendChild(b);
    });
    render();
  }

  function render() {
    Object.keys(buttons).forEach(function (format) {
      var job = jobs[format];
      var name = format.toUpperCase();
      var text = "↓ " + name;
      var title = "Als " + name + " herunterladen";
      if (active(job)) {
        text =
          job.status === "progress"
            ? name + " " + Math.floor(job.percent || 0) + " %" +
              (job.size ? " von " + YTSD_SIZE(job.size) : "")
            : job.status === "convert"
              ? name + " wird erstellt …"
              : name + " startet …";
        title = "Klicken zum Abbrechen";
      } else if (job && job.status === "done") {
        text = "✓ " + name;
        title = "Gespeichert: " + job.file;
      } else if (job && job.status === "error") {
        text = "⚠ " + name;
        title = job.error;
      }
      buttons[format].textContent = text;
      buttons[format].title = title;
      buttons[format].setAttribute("aria-label", text + ". " + title);
    });
    var failed = Object.keys(jobs).filter(function (f) {
      return jobs[f].status === "error";
    })[0];
    var note = box.querySelector("span");
    if (failed && !note) {
      note = document.createElement("span");
      note.setAttribute("role", "alert");
      box.appendChild(note);
    }
    if (note) {
      if (failed) note.textContent = jobs[failed].error;
      else note.remove();
    }
  }

  // YouTube baut die Seite ohne Neuladen um, deshalb regelmäßig prüfen.
  function tick() {
    var v = videoId();
    if (!enabled || !v) {
      if (box) box.remove();
      shownFor = null;
      return;
    }
    if (!box) build();
    if (shownFor !== v) {
      shownFor = v;
      jobs = {};
      render();
      send({ type: "dl-query", videoId: v }, function (res) {
        if (!res || videoId() !== v) return;
        res.jobs.forEach(function (j) {
          jobs[j.format] = j;
        });
        render();
      });
    }
    var top = document.querySelector("ytd-watch-metadata #top-row");
    if (top && top.nextElementSibling !== box) {
      top.insertAdjacentElement("afterend", box);
    }
  }

  chrome.runtime.onMessage.addListener(function (msg) {
    if (!msg || msg.type !== "dl-state" || msg.job.listId || !box) return;
    if (msg.job.videoId !== videoId()) return;
    jobs[msg.job.format] = msg.job;
    render();
  });

  chrome.storage.sync.get({ showDownload: YTSD_DEFAULTS.showDownload }, function (r) {
    enabled = !!r.showDownload;
    tick();
  });
  chrome.storage.onChanged.addListener(function (c, area) {
    if (area === "sync" && c.showDownload) {
      enabled = !!c.showDownload.newValue;
      tick();
    }
  });

  setInterval(tick, 700);
  window.addEventListener("yt-navigate-finish", tick, true);

  var st = document.createElement("style");
  st.textContent =
    ".ytsd-dl{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:10px 0 0;" +
    "font-family:Roboto,Arial,sans-serif;font-size:14px;color:#0f0f0f}" +
    "html[dark] .ytsd-dl{color:#f1f1f1}" +
    ".ytsd-dl button{height:36px;padding:0 16px;border:0;border-radius:18px;cursor:pointer;" +
    "font:500 14px Roboto,Arial,sans-serif;color:inherit;" +
    "background:rgba(128,128,128,.18)}" +
    ".ytsd-dl button:hover{background:rgba(128,128,128,.32)}" +
    ".ytsd-dl button:focus-visible{outline:2px solid currentColor;outline-offset:2px}";
  (document.head || document.documentElement).appendChild(st);
})();
