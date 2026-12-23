/* Optionen: Download-Qualität und Prüfung des Hilfsprogramms. */

(function () {
  "use strict";

  var D = window.YTSD_DEFAULTS;
  var statusEl = document.getElementById("helperStatus");

  document.querySelectorAll("select[data-select]").forEach(function (sel) {
    var key = sel.dataset.select;
    var query = {};
    query[key] = D[key];
    chrome.storage.sync.get(query, function (r) {
      sel.value = r[key];
    });
    sel.addEventListener("change", function () {
      var patch = {};
      patch[key] = sel.value;
      chrome.storage.sync.set(patch);
    });
  });

  function check() {
    statusEl.textContent = "Wird geprüft …";
    chrome.runtime.sendMessage({ type: "dl-check" }, function (res) {
      if (chrome.runtime.lastError || !res) {
        statusEl.textContent = "Prüfung fehlgeschlagen.";
      } else if (res.error) {
        statusEl.textContent = res.error;
      } else if (res.missing.length) {
        statusEl.textContent =
          "Es fehlt: " + res.missing.join(", ") + ". Bitte helper/install.bat ausführen.";
      } else {
        statusEl.textContent = "Bereit (yt-dlp " + res.version + "). Ziel: " + res.folder;
      }
    });
  }

  document.getElementById("helperCheck").addEventListener("click", check);
  check();
})();
