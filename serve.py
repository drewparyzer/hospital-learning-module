"""Local dev server for the learning module, with save-to-disk for the editor.

    python serve.py            -> http://localhost:8000/?layout
    python serve.py 8080       -> different port

- Serves this folder with caching off, so edits to engine.js / layout.js /
  style.css / module.json show up on the next load.
- POST /api/save?file=module.json writes the editor's module straight to disk.
  Only module.json and demo-module.json can be written. The body must be valid
  JSON with a "slides" list. The previous file is copied to .backups/ first
  (newest 30 kept), and the write goes through a temp file so a crash can't
  leave a half-written module.json.
- Listens on 127.0.0.1 only, so nothing else on the network can reach it.
"""
import json
import os
import shutil
import sys
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
WRITABLE = {"module.json", "demo-module.json"}
BACKUP_DIR = os.path.join(ROOT, ".backups")
KEEP_BACKUPS = 30
MAX_BODY = 20 * 1024 * 1024


def backup(path, name):
    if not os.path.exists(path):
        return None
    os.makedirs(BACKUP_DIR, exist_ok=True)
    stem = name.rsplit(".", 1)[0]
    dest = os.path.join(BACKUP_DIR, f"{stem}-{time.strftime('%Y%m%d-%H%M%S')}.json")
    shutil.copy2(path, dest)
    old = sorted(f for f in os.listdir(BACKUP_DIR) if f.startswith(stem + "-"))
    for f in old[:-KEEP_BACKUPS]:
        try:
            os.remove(os.path.join(BACKUP_DIR, f))
        except OSError:
            pass
    return os.path.basename(dest)


def file_version(path):
    """A token that changes whenever the file is rewritten."""
    try:
        st = os.stat(path)
    except OSError:
        return "missing"
    return f"{st.st_mtime_ns}-{st.st_size}"


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Expires", "0")
        super().end_headers()

    def reply(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/api/version":
            name = (parse_qs(url.query).get("file") or ["module.json"])[0]
            if name not in WRITABLE:
                return self.reply(400, {"ok": False, "error": f"unknown file {name}"})
            return self.reply(200, {"ok": True, "version": file_version(os.path.join(ROOT, name))})
        return super().do_GET()

    def do_POST(self):
        url = urlparse(self.path)
        if url.path != "/api/save":
            return self.reply(404, {"ok": False, "error": "unknown endpoint"})
        # Only accept saves from pages this server itself served.
        origin = self.headers.get("Origin")
        host = self.headers.get("Host", "")
        if origin and urlparse(origin).netloc != host:
            return self.reply(403, {"ok": False, "error": "cross-origin save refused"})
        name = (parse_qs(url.query).get("file") or ["module.json"])[0]
        if name not in WRITABLE:
            return self.reply(400, {"ok": False, "error": f"can't write {name}"})
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_BODY:
            return self.reply(400, {"ok": False, "error": "empty or too large"})
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            return self.reply(400, {"ok": False, "error": f"not valid JSON: {e}"})
        if not isinstance(data, dict) or not isinstance(data.get("slides"), list) or not data["slides"]:
            return self.reply(400, {"ok": False, "error": "no slides in module; refusing to overwrite"})

        path = os.path.join(ROOT, name)
        # Stale-tab guard: the editor sends the file version it loaded. If the
        # file changed since then (edited by hand, by Claude, or saved from
        # another tab), refuse instead of silently overwriting those changes.
        # Editors too old to send a version are refused as well.
        base = self.headers.get("X-Base-Version")
        current = file_version(path)
        if base != current:
            return self.reply(409, {"ok": False, "error": "changed-on-disk", "version": current})
        # Keep the file's existing line endings so git diffs show only real edits.
        newline, trailing = "\n", True
        try:
            with open(path, "rb") as f:
                raw = f.read()
            newline = "\r\n" if b"\r\n" in raw[:4096] else "\n"
            trailing = raw.endswith(b"\n")
        except OSError:
            pass
        try:
            saved_backup = backup(path, name)
            tmp = path + ".tmp"
            with open(tmp, "w", encoding="utf-8", newline=newline) as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                if trailing:
                    f.write("\n")
            os.replace(tmp, path)
        except OSError as e:
            return self.reply(500, {"ok": False, "error": str(e)})
        self.log_message("saved %s (%d slides, backup %s)", name, len(data["slides"]), saved_backup)
        return self.reply(200, {"ok": True, "file": name, "slides": len(data["slides"]),
                                "backup": saved_backup, "savedAt": time.strftime("%H:%M:%S"),
                                "version": file_version(path)})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    server = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=ROOT))
    print(f"Serving {ROOT} on http://localhost:{port}/?layout  (save enabled)", flush=True)
    server.serve_forever()
