"""Hilfsprogramm für die Download-Knöpfe der Erweiterung (Native Messaging).

Chrome startet dieses Skript und spricht über stdin/stdout mit ihm: je Nachricht
4 Byte Länge, dann JSON. Angenommen werden nur Video- und Playlist-IDs, Format,
Qualität und ein Ordnername.
Bricht die Verbindung ab, wird ein laufender Download beendet.

yt-dlp arbeitet in einem temporären Ordner. Die fertige Datei holt sich der
Browser über einen lokalen Server (nur 127.0.0.1, geheime Adresse je Datei),
damit sie in seiner Download-Liste steht. Holt er sie nicht ab, legt das
Hilfsprogramm sie selbst in den Download-Ordner.
"""

import json
import os
import re
import secrets
import select
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

API = 2  # Stand der Schnittstelle zur Erweiterung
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


def build_command(urls, fmt, quality, folder, playlist=False, archive=None):
    cmd = [
        shutil.which("yt-dlp") or "yt-dlp",
        "--ignore-config", "--yes-playlist" if playlist else "--no-playlist", "--newline", "--progress",
        "--encoding", "utf-8", "--color", "never", "--windows-filenames",
        "--no-mtime", "--embed-metadata",
        "--progress-template", "download:@P %(progress.downloaded_bytes)s"
        " %(progress.total_bytes,progress.total_bytes_estimate)s %(info.n_entries)s",
        "--progress-template", "postprocess:@C",
        "--print", "before_dl:@B %(filesize,filesize_approx)s %(filename)s",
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
    if archive:
        cmd += ["--download-archive", str(archive)]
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


class Transfer:
    """Eine Datei, die der Browser abholt."""

    def __init__(self, name):
        self.name = name  # relativ zu Downloads/YouTube
        self.token = secrets.token_urlsafe(24)
        self.path = None
        self.ready = threading.Event()  # Datei fertig oder fehlgeschlagen
        self.claimed = threading.Event()  # Browser hat die Verbindung geöffnet
        self.closed = threading.Event()  # Übertragung beendet
        self.ok = False


class Handover:
    """Lokaler Server, von dem der Browser die Dateien abholt."""

    def __init__(self, on_cancel):
        self.transfers = {}
        handover = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def do_GET(self):
                transfer = handover.transfers.pop(self.path.strip("/"), None)
                if not transfer:
                    self.send_error(404)
                    return
                self.close_connection = True
                transfer.claimed.set()
                try:
                    # Antwort sofort beginnen: Der Eintrag erscheint dann schon
                    # beim Start in der Download-Liste.
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    # Ohne nosniff wartet Chrome auf die ersten Bytes.
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    while not transfer.ready.wait(0.3):
                        if self.browser_gone():
                            on_cancel(transfer)
                            return
                    if not transfer.path:
                        # Ohne Schlussblock wertet der Browser es als Fehler.
                        return
                    with open(transfer.path, "rb") as file:
                        while chunk := file.read(1 << 18):
                            self.wfile.write(b"%x\r\n" % len(chunk) + chunk + b"\r\n")
                    self.wfile.write(b"0\r\n\r\n")
                    self.wfile.flush()
                    transfer.ok = True
                except OSError:
                    pass
                finally:
                    transfer.closed.set()

            def browser_gone(self):
                readable, _, _ = select.select([self.connection], [], [], 0)
                if not readable:
                    return False
                try:
                    return not self.connection.recv(1, socket.MSG_PEEK)
                except OSError:
                    return True

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def offer(self, name):
        transfer = Transfer(name)
        self.transfers[transfer.token] = transfer
        send(
            status="file",
            name=name,
            url="http://127.0.0.1:%d/%s" % (self.server.server_port, transfer.token),
        )
        return transfer

    def finish(self, transfer, path, folder):
        """Datei übergeben und warten, bis der Browser sie hat."""
        transfer.path = path
        transfer.ready.set()
        if not transfer.claimed.wait(10):
            if self.transfers.pop(transfer.token, None):
                target = folder / transfer.name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(path), str(target))
                return
        transfer.closed.wait()
        Path(path).unlink(missing_ok=True)


def existing_ids(folder, fmt):
    """IDs der Videos, die schon im Playlist-Ordner liegen."""
    if not folder.is_dir():
        return []
    names = (re.search(r"\[([A-Za-z0-9_-]{11})\]\.%s$" % fmt, f.name) for f in folder.iterdir())
    return [m[1] for m in names if m]


def playlist_folder(url, base):
    """Ordnername, den yt-dlp für die Playlist vergeben wird."""
    result = subprocess.run(
        [shutil.which("yt-dlp"), "--ignore-config", "--flat-playlist", "-I", "1",
         "--encoding", "utf-8", "--windows-filenames", "--print", "filename",
         "-o", "%(playlist_title,playlist_id).100B", "--", url],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        encoding="utf-8", errors="replace", creationflags=NO_WINDOW,
    )  # fmt: skip
    name = result.stdout.strip()
    return base / name if name else None


def make_temp():
    """Arbeitsordner anlegen und liegen gebliebene alte entfernen."""
    root = Path(tempfile.gettempdir()) / "ru-focus"
    root.mkdir(exist_ok=True)
    for old in root.iterdir():
        try:
            if time.time() - old.stat().st_mtime > 86400:
                shutil.rmtree(old, ignore_errors=True)
        except OSError:
            pass
    return Path(tempfile.mkdtemp(dir=root))


def download(urls, fmt, quality, folder, playlist=False):
    """folder ist der Zielordner, bei Playlists per URL der übergeordnete."""
    temp = make_temp()
    try:
        run_download(urls, fmt, quality, folder, playlist, temp)
    finally:
        shutil.rmtree(temp, ignore_errors=True)


def run_download(urls, fmt, quality, folder, playlist, temp):
    many = playlist or len(urls) > 1
    base = downloads_folder()
    prefix = folder.relative_to(base)
    archive, skipped = None, 0
    if many:
        target = playlist_folder(urls[0], base) if playlist else folder
        known = existing_ids(target, fmt) if target else []
        if not playlist:
            known = [i for i in known if WATCH + i in urls]
        skipped = len(known)
        archive = temp / "archive.txt"
        archive.write_text("".join("youtube %s\n" % i for i in known), "utf-8")

    process = subprocess.Popen(
        build_command(urls, fmt, quality, temp / "files", playlist, archive),
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        encoding="utf-8", errors="replace",
        creationflags=NO_WINDOW, start_new_session=not WINDOWS,
    )  # fmt: skip
    cancelled = threading.Event()

    def watch_browser():
        while read_message() is not None:
            pass
        cancelled.set()
        kill_tree(process)

    def cancelled_in_browser(transfer):
        if not many:  # bei Playlists wird nur dieser eine Titel ausgelassen
            cancelled.set()
            kill_tree(process)

    threading.Thread(target=watch_browser, daemon=True).start()
    handover = Handover(cancelled_in_browser)

    error, last, transfer = "", None, None
    done, failed, total = 0, 0, len(urls) - skipped if len(urls) > 1 else 0
    size, finished, previous = 0, 0, 0  # Bytes; MP4 lädt Bild und Ton nacheinander

    def position():
        if not many:
            return {}
        item = done + failed + 1
        return {"item": min(item, total) if total > 0 else item, "total": max(total, 0)}

    def number(text):
        try:
            return int(float(text))
        except ValueError:
            return 0

    for line in process.stdout:
        line = line.strip()
        if line.startswith("@B "):
            _, bytes_total, path = line.split(" ", 2)
            size, finished, previous, last = number(bytes_total), 0, 0, None
            name = Path(path).relative_to(temp / "files").with_suffix("." + fmt)
            transfer = handover.offer((prefix / name).as_posix())
        elif line.startswith("@P "):
            loaded, stream, entries = (number(x) for x in line.split()[1:4])
            if loaded < previous:
                finished += previous
            previous = loaded
            if playlist and entries:
                total = entries - skipped
            whole = max(size, finished + stream)
            percent = min(99, 100 * (finished + loaded) // whole) if whole else 0
            if percent != last:
                last = percent
                send(status="progress", percent=percent, size=whole, **position())
        elif line.startswith("@C"):
            if transfer and last != "convert":
                last = "convert"
                send(status="convert", **position())
        elif line.startswith("@F "):
            handover.finish(transfer, line[3:], base)
            name, transfer = transfer.name, None
            done += 1
        elif line.startswith("ERROR:"):
            error = line
            failed += 1
            if transfer:
                transfer.ready.set()  # ohne Datei: der Browser meldet einen Fehler
                transfer = None

    code = process.wait()
    if transfer:
        transfer.ready.set()
        transfer.closed.wait(2)
    if cancelled.is_set():
        send(status="cancelled")
    elif many and (done or skipped):
        path = (base / name).parent if done else target
        send(status="done", file=str(path), count=done, failed=failed, skipped=skipped)
    elif code == 0 and done:
        send(status="done", file=str(base / name))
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
        send(api=API, missing=missing, version=version, folder=str(downloads_folder()))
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
