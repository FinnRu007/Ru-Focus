/* ============================================================
   Content-Script für youtube.com (isolierter Kontext)
   ------------------------------------------------------------
   - liest die Einstellungen und reicht die player-relevanten
     über das Attribut data-ytsd-cfg an src/player-main.js weiter
   - blendet die Dislike-Zahl ein (Quelle: returnyoutubedislike.com)
   - macht übersetzte Video-Titel wieder zum Original
   ============================================================ */

(function () {
  "use strict";

  var LOG = "[YTSD]";
  // Diagnose-Ausgaben nur als console.debug (blenden sich standardmäßig aus,
  // sichtbar über die Log-Stufe "Verbose" in den DevTools).
  console.debug(LOG, "Wiedergabe-Script aktiv auf", location.pathname);

  var D = typeof YTSD_DEFAULTS !== "undefined" ? YTSD_DEFAULTS : {};
  var settings = Object.assign({}, D);

  /* ---------- Einstellungen an die Seite (MAIN world) ----------
     Übergabe über ein Attribut an <html> – funktioniert unabhängig
     von postMessage-Feinheiten, weil das DOM geteilt wird.          */

  function pushToMain() {
    try {
      document.documentElement.setAttribute(
        "data-ytsd-cfg",
        JSON.stringify({
          setStartVolume: !!settings.setStartVolume,
          startVolume: settings.startVolume,
          disableAutoCaptions: !!settings.disableAutoCaptions,
          disableAutoTranslate: !!settings.disableAutoTranslate
        })
      );
    } catch (e) {}
  }

  chrome.storage.sync.get(D, function (res) {
    settings = Object.assign({}, D, res);
    console.debug(LOG, "Einstellungen geladen", settings);
    pushToMain();
    tick();
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "sync") return;
    Object.keys(changes).forEach(function (k) {
      settings[k] = changes[k].newValue;
    });
    pushToMain();
  });

  /* ---------- Takt ---------- */

  function currentVideoId() {
    try {
      if (location.pathname === "/watch") {
        return new URLSearchParams(location.search).get("v");
      }
    } catch (e) {}
    return null;
  }

  setInterval(tick, 700);
  window.addEventListener(
    "yt-navigate-finish",
    function () {
      pushToMain();
      setTimeout(tick, 250);
    },
    true
  );

  function tick() {
    var v = currentVideoId();
    if (!v) return;
    if (settings.showDislikes) updateDislikes(v);
    if (settings.disableAutoTranslate) fixTitle(v);
  }

  /* ---------- Dislike-Zahl ---------- */

  var dislikeCount = {}; // videoId -> Zahl | null
  var dislikeTries = {}; // videoId -> Anzahl der Abrufe

  function compact(n) {
    try {
      return new Intl.NumberFormat(navigator.language || "de", {
        notation: "compact",
        maximumFractionDigits: 1
      }).format(n);
    } catch (e) {
      return String(n);
    }
  }

  function updateDislikes(v) {
    var n = dislikeCount[v];
    if (n === undefined) {
      dislikeCount[v] = null; // Platzhalter gegen Mehrfach-Abfragen
      try {
        chrome.runtime.sendMessage({ type: "ryd", videoId: v }, function (resp) {
          if (chrome.runtime.lastError) {
            console.debug(LOG, "Dislike-Abruf:", chrome.runtime.lastError.message);
          }
          dislikeCount[v] =
            resp && typeof resp.dislikes === "number" ? resp.dislikes : null;
          console.debug(LOG, "Dislikes für", v, "=", dislikeCount[v]);
          dislikeTries[v] = (dislikeTries[v] || 0) + 1;
          if (dislikeCount[v] === null && dislikeTries[v] < 5) {
            // Abruf fehlgeschlagen: mit wachsendem Abstand erneut versuchen.
            setTimeout(function () {
              delete dislikeCount[v];
            }, 2000 * dislikeTries[v]);
          }
          if (currentVideoId() === v) renderDislikes(v);
        });
      } catch (e) {
        console.debug(LOG, "sendMessage-Fehler:", e);
      }
      return;
    }
    renderDislikes(v);
  }

  // YouTube hält mehrere Dislike-Buttons im DOM (Player-Overlay, versteckte
  // Kopien, Kommentare). Gesucht ist der sichtbare unter dem Video.
  function findDislikeButton() {
    var selectors = [
      "ytd-watch-metadata dislike-button-view-model button",
      "ytd-watch-metadata #segmented-dislike-button button",
      "ytd-watch-metadata segmented-like-dislike-button-view-model button:last-of-type",
      "segmented-like-dislike-button-view-model dislike-button-view-model button",
      "ytd-toggle-button-renderer#dislike-button button"
    ];
    for (var i = 0; i < selectors.length; i++) {
      var found = document.querySelectorAll(selectors[i]);
      for (var k = 0; k < found.length; k++) {
        var box = found[k].getBoundingClientRect();
        if (box.width > 0 && box.height > 0 && !found[k].closest("#comments, #movie_player")) {
          return found[k];
        }
      }
    }
    return null;
  }

  // Die Zahl sitzt im Dislike-Button selbst, direkt hinter dem Daumen. Den
  // nötigen Platz schafft das CSS am Dateiende (YouTube gibt eine feste Breite vor).
  function renderDislikes(v) {
    var n = dislikeCount[v];
    var btn = findDislikeButton();
    var txt = document.querySelector(".ytsd-dislike-count");
    if (n === null || n === undefined) {
      if (txt) txt.remove(); // sonst bliebe die Zahl des vorigen Videos stehen
      return;
    }
    if (!btn || !btn.firstElementChild) return;

    if (!txt) {
      txt = document.createElement("span");
      txt.className = "ytsd-dislike-count";
    }
    var label = compact(n);
    if (txt.textContent !== label) txt.textContent = label;
    if (txt.parentElement !== btn) {
      btn.firstElementChild.insertAdjacentElement("afterend", txt);
    }
  }

  /* ---------- übersetzten Titel zurücksetzen ---------- */

  var titleCache = {};

  function applyTitle(orig) {
    var h1 = document.querySelector(
      "ytd-watch-metadata h1 yt-formatted-string, " +
        "ytd-watch-metadata h1 .yt-core-attributed-string, " +
        "ytd-watch-metadata #title h1"
    );
    if (h1 && h1.textContent.trim() && h1.textContent.trim() !== orig) {
      h1.textContent = orig;
    }
    if (/-\s*YouTube\s*$/.test(document.title) && document.title.indexOf(orig) !== 0) {
      document.title = orig + " - YouTube";
    }
  }

  function fixTitle(v) {
    var orig = titleCache[v];
    if (orig === undefined) {
      titleCache[v] = null;
      fetch(
        "https://www.youtube.com/oembed?format=json&url=" +
          encodeURIComponent("https://www.youtube.com/watch?v=" + v)
      )
        .then(function (r) {
          return r.ok ? r.json() : null;
        })
        .then(function (d) {
          titleCache[v] = d && d.title ? d.title : null;
          if (titleCache[v] && currentVideoId() === v) applyTitle(titleCache[v]);
        })
        .catch(function () {});
      return;
    }
    if (orig) applyTitle(orig);
  }

  /* ---------- kleine Stil-Ergänzung für die Dislike-Zahl ---------- */

  var st = document.createElement("style");
  st.textContent =
    "button:has(> .ytsd-dislike-count){" +
    "display:inline-flex !important;align-items:center;justify-content:center;" +
    "width:auto !important;max-width:none !important;padding:0 16px 0 12px !important}" +
    ":is(dislike-button-view-model,#segmented-dislike-button):has(.ytsd-dislike-count)," +
    ":is(dislike-button-view-model,#segmented-dislike-button) :has(> button > .ytsd-dislike-count){" +
    "width:auto !important;max-width:none !important;overflow:visible !important}" +
    ".ytsd-dislike-count{flex:none;margin-left:6px;font:inherit;color:inherit;" +
    "white-space:nowrap;pointer-events:none}";
  (document.head || document.documentElement).appendChild(st);
})();
