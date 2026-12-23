/* ============================================================
   Standard-Einstellungen der Erweiterung.
   Wird in jeden Kontext geladen (Content-Scripts, Service-Worker,
   Options-/Popup-Seite) und dient überall als Fallback.
   ============================================================ */

var YTSD_DEFAULTS = {
  // YouTube – aufräumen
  hideShorts: true,        // Shorts-Regale und Shorts in Listen ausblenden
  redirectShorts: true,    // /shorts/<id> automatisch auf /watch?v=<id> umleiten
  hidePlayables: true,     // YouTube Playables (Spiele) ausblenden
  hideSurveys: true,       // Umfragen, Feedback- und "Nudge"-Einblendungen ausblenden

  // YouTube – Wiedergabe
  showDislikes: true,          // Dislike-Zahl am Video anzeigen (Quelle: returnyoutubedislike.com)
  disableAutoTranslate: true,  // automatische Übersetzung von Titel/Audiospur rückgängig machen
  disableAutoCaptions: true,   // keine automatisch eingeblendeten Untertitel
  setStartVolume: false,       // Startlautstärke fest vorgeben
  startVolume: 50,             // 0–100 (nur wirksam, wenn setStartVolume an ist)

  // YouTube: Download (braucht das Hilfsprogramm aus helper/)
  showDownload: true,      // MP3-/MP4-Knöpfe unter dem Video anzeigen
  mp3Quality: "best",      // best | 320 | 192 | 128
  mp4Quality: "1080",      // best | 1080 | 720 | 480

  // Cookie-Banner
  autoRejectCookies: true, // Auf jeder Website versuchen, alle optionalen Cookies abzulehnen

  // Website-Blocker
  blockEnabled: true,      // Blocker global an/aus
  blocklist: ["instagram.com"]  // gesperrte Domains (ohne "https://" / "www.")
};

// Größe wie im Download-Bereich von Chrome, z. B. "12,3 MB".
function YTSD_SIZE(bytes) {
  if (!bytes) return "";
  var mb = bytes / 1048576;
  return mb >= 1024
    ? (mb / 1024).toFixed(1).replace(".", ",") + " GB"
    : mb.toFixed(mb < 10 ? 1 : 0).replace(".", ",") + " MB";
}

// In Service-Worker (importScripts) verfügbar machen:
if (typeof self !== "undefined") {
  self.YTSD_DEFAULTS = YTSD_DEFAULTS;
}
