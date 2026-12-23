"""Hilfsprogramm für die Download-Knöpfe der Erweiterung (Native Messaging).

Chrome startet dieses Skript und spricht über stdin/stdout mit ihm: je Nachricht
4 Byte Länge, dann JSON. Angenommen werden nur Video- und Playlist-IDs, Format,
Qualität und ein Ordnername.
Bricht die Verbindung ab, wird ein laufender Download beendet.
"""

import json
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
from pathlib import Path

WINDOWS = os.name == "nt"
NO_WINDOW = 0x08000000 if WINDOWS else 0  # CREATE_NO_WINDOW
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
LIST_ID = re.compile(r"[A-Za-z0-9_-]{2,100}")
WATCH = "https://www.youtube.com/watch?v="
MP3 = {"best": "0", "320": "320K", "192": "192K", "128": "128K"}
MP4 = {"best": "res", "1080": "res:1080", "720": "res:720", "480": "res:480"}
_write_lock = threading.Lock()


def read_message():
    header = sys.stdin.buffer.read(4)
    if len(header) < 4:
        return None
    size = struct.unpack("=I", header)[0]
    if size > 65536:
        return None
    return json.loads(sys.stdin.buffer.read(size))


def send(**message):
    data = json.dumps(message).encode("utf-8")
    with _write_lock:
        try:
            sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
            sys.stdout.buffer.flush()
        except OSError:
            pass  # Browser hat die Verbindung bereits geschlossen


def extend_path():
    """winget-Ordner ergänzen: Ein vor der Installation gestarteter Browser
    kennt den neuen PATH noch nicht."""
    if not WINDOWS:
        return
    winget = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet"
    folders = [winget / "Links"]
    for exe in ("yt-dlp.exe", "ffmpeg.exe", "deno.exe"):
        if not shutil.which(exe) and not (winget / "Links" / exe).exists():
            folders += [p.parent for p in (winget / "Packages").glob("**/" + exe)]
    os.environ["PATH"] = os.pathsep.join(
        [os.environ.get("PATH", "")] + [str(f) for f in folders]
    )


def downloads_folder():
    base = Path.home() / "Downloads"
    if WINDOWS:
        import winreg

        try:
            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
            ) as key:
                value, _ = winreg.QueryValueEx(
                    key, "{374DE290-123F-4565-9164-39C4925E467B}"
                )
                base = Path(os.path.expandvars(value))
        except OSError:
            pass
    return base / "YouTube"


def missing_tools():
    missing = [t for t in ("yt-dlp", "ffmpeg", "ffprobe") if not shutil.which(t)]
    if not shutil.which("deno") and not shutil.which("node"):
        missing.append("deno")
    return missing


def folder_name(title):
    """Playlist-Titel als gültiger Windows-Ordnername."""
    name = re.sub(r'[<>:"/\\|?*%$~\x00-\x1f]', "_", str(title or ""))[:100]
    name = name.strip(" .")
    if not name or re.fullmatch(r"(?i)(con|prn|aux|nul|com\d|lpt\d)(\..*)?", name):
        name = "Playlist " + name
    return name.strip()


def build_command(urls, fmt, quality, folder, playlist=False):
    cmd = [
        shutil.which("yt-dlp") or "yt-dlp",
        "--ignore-config", "--yes-playlist" if playlist else "--no-playlist", "--newline", "--progress",
        "--encoding", "utf-8", "--color", "never", "--windows-filenames",
        "--no-mtime", "--embed-metadata",
        "--progress-template", "download:@P %(progress._percent_str)s %(info.n_entries)s",
        "--progress-template", "postprocess:@C",
        "--print", "after_move:@F %(filepath)s",
        "-P", str(folder),
        "-o", ("%(playlist_title,playlist_id).100B/" if playlist else "")
        + "%(title).150B [%(id)s].%(ext)s",
    ]  # fmt: skip
    if not shutil.which("deno") and shutil.which("node"):
        cmd += ["--js-runtimes", "node"]
    if fmt == "mp3":
        cmd += ["-f", "ba/b", "-x", "--audio-format", "mp3",
                "--audio-quality", MP3[quality],
                "--embed-thumbnail", "--convert-thumbnails", "jpg"]  # fmt: skip
    else:
        # "lang" zuerst: Originalton statt übersetzter Tonspur.
        # H.264/AAC läuft überall, bei 4K gibt es nur VP9 oder AV1.
        cmd += ["-f", "bv*+ba/b", "-S",
                "lang," + MP4[quality] + ",vcodec:h264,acodec:aac",
                "--merge-output-format", "mp4", "--remux-video", "mp4"]  # fmt: skip
    if playlist or len(urls) > 1:
        # Kleine Pausen, damit YouTube bei vielen Titeln nicht sperrt.
        cmd += ["--sleep-interval", "1", "--max-sleep-interval", "4"]
    return cmd + ["--"] + urls


def friendly_error(text):
    low = text.lower()
    if "not a bot" in low or "sign in" in low:
        return "YouTube verlangt für dieses Video eine Anmeldung."
    if "playlist" in low and ("not exist" in low or "private" in low or "unviewable" in low):
        return "Die Playlist ist privat. Bitte auf „Nicht gelistet“ stellen."
    if "private video" in low or "unavailable" in low:
        return "Das Video ist nicht verfügbar."
    if "403" in low or "challenge" in low or "requested format" in low:
        return "YouTube hat etwas geändert. Bitte helper/update.bat ausführen."
    return (text or "Unbekannter Fehler.").removeprefix("ERROR: ")[:300]


def kill_tree(process):
    if process.poll() is not None:
        return
    if WINDOWS:
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(process.pid)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=NO_WINDOW,
        )  # fmt: skip
    else:
        import signal

        os.killpg(process.pid, signal.SIGTERM)


def download(urls, fmt, quality, folder, playlist=False):
    many = playlist or len(urls) > 1
    folder.mkdir(parents=True, exist_ok=True)
    process = subprocess.Popen(
        build_command(urls, fmt, quality, folder, playlist),
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        encoding="utf-8", errors="replace",
        creationflags=NO_WINDOW, start_new_session=not WINDOWS,
    )  # fmt: skip

    def watch_browser():
        while read_message() is not None:
            pass
        kill_tree(process)

    threading.Thread(target=watch_browser, daemon=True).start()

    error, file, last = "", "", None
    done, failed, total = 0, 0, len(urls) if len(urls) > 1 else 0

    def position():
        if not many:
            return {}
        item = done + failed + 1
        return {"item": min(item, total) if total else item, "total": total}

    for line in process.stdout:
        line = line.strip()
        if line.startswith("@P"):
            match = re.search(r"([\d.]+)%\s*(\d+)?", line)
            if match and match[2] and playlist:
                total = int(match[2])
            if match and int(float(match[1])) != last:
                last = int(float(match[1]))
                send(status="progress", percent=last, **position())
        elif line.startswith("@C"):
            if last != "convert":
                last = "convert"
                send(status="convert", **position())
        elif line.startswith("@F "):
            file, last = line[3:], None
            done += 1
        elif line.startswith("ERROR:"):
            error, last = line, None
            failed += 1
    code = process.wait()
    if many and done:
        send(status="done", file=str(Path(file).parent), count=done, failed=failed)
    elif code == 0 and file:
        send(status="done", file=file)
    else:
        send(status="error", error=friendly_error(error))


def main():
    message = read_message()
    if not isinstance(message, dict):
        return
    extend_path()
    missing = missing_tools()

    if message.get("action") == "check":
        version = ""
        if "yt-dlp" not in missing:
            version = subprocess.run(
                [shutil.which("yt-dlp"), "--version"],
                stdin=subprocess.DEVNULL, capture_output=True, text=True,
                creationflags=NO_WINDOW,
            ).stdout.strip()  # fmt: skip
        send(missing=missing, version=version, folder=str(downloads_folder()))
        return

    action, fmt = message.get("action"), message.get("format")
    quality = str(message.get("quality"))
    table = {"mp3": MP3, "mp4": MP4}.get(fmt)
    folder, playlist, urls = downloads_folder(), False, []

    if action == "download" and VIDEO_ID.fullmatch(str(message.get("videoId"))):
        urls = [WATCH + message["videoId"]]
    elif action == "playlist":
        ids = message.get("videoIds")
        if isinstance(ids, list) and ids:
            # Mixe und persönliche Listen: genau die im Browser sichtbaren Videos.
            if len(ids) <= 200 and all(VIDEO_ID.fullmatch(str(i)) for i in ids):
                urls = [WATCH + i for i in ids]
                folder = folder / folder_name(message.get("title"))
        elif LIST_ID.fullmatch(str(message.get("listId"))):
            urls = ["https://www.youtube.com/playlist?list=" + message["listId"]]
            playlist = True

    if not urls or table is None or quality not in table:
        send(status="error", error="Ungültige Anfrage.")
    elif missing:
        send(
            status="error",
            error="Es fehlt: " + ", ".join(missing) + ". Bitte helper/install.bat ausführen.",
        )
    else:
        try:
            download(urls, fmt, quality, folder, playlist)
        except OSError as exc:
            send(status="error", error=str(exc))


if __name__ == "__main__":
    main()
    # Direkt beenden: Der Lese-Thread wartet sonst noch auf stdin.
    os._exit(0)
