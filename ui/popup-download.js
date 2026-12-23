/* Popup: MP3/MP4 für das Video im aktuellen Tab. */

(function () {
  "use strict";

  var area = document.getElementById("download");
  var statusEl = document.getElementById("downloadStatus");
  var cancelBtn = document.getElementById("downloadCancel");
  var videoId = null;
  var current = null;
  var tabId = null;

  function show(job) {
    current = job;
    var name = job.format.toUpperCase();
    var texts = {
      start: name + " startet …",
      progress: name + ": " + Math.floor(job.percent || 0) + " %" +
        (job.size ? " von " + YTSD_SIZE(job.size) : ""),
      convert: name + " wird erstellt …",
      done: "Gespeichert: " + job.file,
      error: job.error,
      cancelled: "Abgebrochen."
    };
    statusEl.textContent = texts[job.status] || "";
    cancelBtn.hidden = ["start", "progress", "convert"].indexOf(job.status) === -1;
  }

  chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
    var url;
    try {
      url = new URL(tabs[0].url);
    } catch (e) {
      return;
    }
    if (!/(^|\.)youtube\.com$/.test(url.hostname)) return;
    tabId = tabs[0].id;
    if (url.searchParams.get("list")) {
      area.hidden = false;
      document.getElementById("playlistActions").hidden = false;
    }
    var id =
      url.pathname === "/watch"
        ? url.searchParams.get("v")
        : (url.pathname.match(/^\/shorts\/([^/]+)/) || [])[1];
    if (!/^[A-Za-z0-9_-]{11}$/.test(id || "")) {
      area.querySelector(".download-actions").hidden = true; // reine Playlist-Seite
      return;
    }
    videoId = id;
    area.hidden = false;
    chrome.runtime.sendMessage({ type: "dl-query", videoId: id }, function (res) {
      if (!chrome.runtime.lastError && res && res.jobs.length) {
        show(res.jobs[res.jobs.length - 1]);
      }
    });
  });

  area.querySelectorAll("[data-format]").forEach(function (b) {
    b.addEventListener("click", function () {
      chrome.runtime.sendMessage({
        type: "dl-start",
        videoId: videoId,
        format: b.dataset.format
      });
    });
  });

  // Startet über den YouTube-Tab, dort erscheint auch der Fortschritt.
  area.querySelectorAll("[data-playlist]").forEach(function (b) {
    b.addEventListener("click", function () {
      chrome.tabs.sendMessage(
        tabId,
        { type: "dl-playlist", format: b.dataset.playlist },
        function () {
          if (chrome.runtime.lastError) {
            statusEl.textContent = "Bitte die YouTube-Seite neu laden.";
          } else {
            window.close();
          }
        }
      );
    });
  });

  cancelBtn.addEventListener("click", function () {
    chrome.runtime.sendMessage({
      type: "dl-cancel",
      videoId: videoId,
      format: current.format
    });
  });

  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg && msg.type === "dl-state" && msg.job.videoId === videoId) show(msg.job);
  });
})();
