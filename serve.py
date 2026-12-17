#!/usr/bin/env python3
"""Dev-сервер для систем без Node: статика + SPA-фолбек + живе оновлення (SSE)
і API адмінки (admin.html) для запису base.json, components.json, exports/ і media/.

    python3 serve.py            → http://localhost:4321   (адмінка: /admin.html)
    PORT=8080 python3 serve.py
"""
import http.server
import ipaddress
import json
import os
import shutil
import socketserver
import threading
import time
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", 4321))
HOST = os.environ.get("HOST", "localhost")
WATCH = ["src", "astro", "public"]

# ---------- API адмінки ----------
ADMIN_API = "/__admin/"
SAVE_FILES = {"base.json", "components.json"}
EXPORTS = ROOT / "exports"
MEDIA = ROOT / "media"
EXPORT_EXT = {".css", ".html", ".json", ".js", ".txt", ".md", ".svg", ".xml", ".webmanifest",
              ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".ico", ".woff", ".woff2"}  # картинки — копія media/ для сайту
MEDIA_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".svg"}
EXPORT_NAMES = {"_redirects"}  # файли без розширення, які можна писати в exports/
KEEP_IN_EXPORTS = {"README.md", ".gitkeep"}
MAX_BODY = 64 * 1024 * 1024


def safe_join(base, rel, exts):
    """Шлях усередині base: без «..», прихованих частин і з дозволеним розширенням."""
    parts = [p for p in rel.replace("\\", "/").split("/") if p]
    if not parts or any(p in (".", "..") or p.startswith(".") for p in parts):
        raise ValueError("недопустимий шлях")
    target = base.joinpath(*parts)
    if base.resolve() not in target.resolve().parents:
        raise ValueError("недопустимий шлях")
    if target.suffix.lower() not in exts and not (base == EXPORTS and target.name in EXPORT_NAMES):
        raise ValueError(f"тип файлу {target.suffix or '(без розширення)'} не дозволено")
    return target


def write_atomic(target, body):
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    tmp.write_bytes(body)
    os.replace(tmp, target)


def list_exports():
    if not EXPORTS.exists():
        return []
    out = []
    for p in sorted(EXPORTS.rglob("*")):
        if p.is_file() and p.name not in KEEP_IN_EXPORTS and not p.name.startswith("."):
            st = p.stat()
            out.append({"path": p.relative_to(EXPORTS).as_posix(), "size": st.st_size, "mtime": int(st.st_mtime * 1000)})
    return out

def data_mtimes():
    """Час зміни base.json і components.json: адмінка за ним помічає правки з іншої вкладки чи редактора."""
    return {n: int((ROOT / n).stat().st_mtime * 1000) for n in SAVE_FILES if (ROOT / n).exists()}


changes = {"n": 0, "file": ""}
cond = threading.Condition()


def snapshot():
    out = {}
    for d in WATCH:
        for p in (ROOT / d).rglob("*") if (ROOT / d).exists() else []:
            if p.is_file():
                out[p] = p.stat().st_mtime
    for p in ROOT.glob("*"):
        if p.is_file() and p.suffix in (".js", ".html", ".webmanifest"):
            out[p] = p.stat().st_mtime
    return out


def watcher():
    prev = snapshot()
    while True:
        time.sleep(0.3)
        cur = snapshot()
        changed = [p for p in cur if prev.get(p) != cur[p]] + [p for p in prev if p not in cur]
        prev = cur
        if changed:
            with cond:
                changes["n"] += 1
                changes["file"] = "/" + changed[0].relative_to(ROOT).as_posix()
                cond.notify_all()
            print(f"  ↻ {changes['file']}")


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".astro": "text/plain; charset=utf-8",
        ".webmanifest": "application/manifest+json",
        ".json": "application/json",
        ".svg": "image/svg+xml",
    }

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *a):
        pass

    # ---------- API адмінки ----------
    def may_write(self):
        """Писати на диск можна лише з цього ж комп'ютера і з цього ж сайту (без CSRF)."""
        try:
            local = ipaddress.ip_address(self.client_address[0].split("%")[0]).is_loopback
        except ValueError:
            local = False
        origin = self.headers.get("Origin")
        same = not origin or urlparse(origin).netloc == self.headers.get("Host")
        return (local or os.environ.get("ADMIN_WRITE") == "1") and same

    def reply_json(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def admin_target(self):
        kind, _, rel = unquote(self.path.split("?", 1)[0])[len(ADMIN_API):].partition("/")
        if kind == "save" and rel in SAVE_FILES:
            return kind, ROOT / rel
        if kind == "export":
            return kind, safe_join(EXPORTS, rel, EXPORT_EXT)
        if kind == "media":
            return kind, safe_join(MEDIA, rel, MEDIA_EXT)
        raise LookupError("невідомий запит")

    def do_PUT(self):
        if not self.path.startswith(ADMIN_API):
            return self.send_error(405)
        if not self.may_write():
            return self.reply_json(403, {"error": "запис дозволено лише з localhost"})
        try:
            kind, target = self.admin_target()
        except LookupError as e:
            return self.reply_json(404, {"error": str(e)})
        except ValueError as e:
            return self.reply_json(400, {"error": str(e)})
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            return self.reply_json(413, {"error": "файл завеликий"})
        body = self.rfile.read(n)
        if kind == "save":
            try:
                json.loads(body)
            except ValueError:
                return self.reply_json(400, {"error": "це не JSON"})
        if kind == "media" and target.exists():  # не перезаписуємо медіа: m.png → m-2.png
            stem, i = target.stem, 2
            while target.exists():
                target = target.with_name(f"{stem}-{i}{target.suffix}")
                i += 1
        write_atomic(target, body)
        print(f"  ✎ {target.relative_to(ROOT).as_posix()}  ({len(body)} B)")
        self.reply_json(200, {"ok": True, "path": target.relative_to(ROOT).as_posix(), "size": len(body)})

    def do_DELETE(self):
        """DELETE /__admin/export — очистити exports/ (README.md лишається);
        DELETE /__admin/media/<файл> — видалити файл із media/."""
        path = self.path.split("?", 1)[0]
        if path.startswith(ADMIN_API + "media/"):
            if not self.may_write():
                return self.reply_json(403, {"error": "запис дозволено лише з localhost"})
            try:
                _, target = self.admin_target()
            except (LookupError, ValueError) as e:
                return self.reply_json(400, {"error": str(e)})
            if not target.is_file():
                return self.reply_json(404, {"error": "файлу немає в media/"})
            target.unlink()
            print(f"  ✗ {target.relative_to(ROOT).as_posix()}")
            return self.reply_json(200, {"ok": True, "path": target.relative_to(ROOT).as_posix()})
        if path.rstrip("/") != ADMIN_API + "export":
            return self.send_error(405)
        if not self.may_write():
            return self.reply_json(403, {"error": "запис дозволено лише з localhost"})
        removed = 0
        for p in list(EXPORTS.iterdir()) if EXPORTS.exists() else []:
            if p.name in KEEP_IN_EXPORTS:
                continue
            shutil.rmtree(p) if p.is_dir() else p.unlink()
            removed += 1
        self.reply_json(200, {"ok": True, "removed": removed})

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/__astro/events":
            return self.events()
        if path == ADMIN_API + "status":
            return self.reply_json(200, {"ok": True, "server": "serve.py", "write": self.may_write(), "exports": list_exports(), "files": data_mtimes()})
        rel = Path(self.translate_path(path))
        if any(part.startswith(".") or part == "node_modules" for part in rel.relative_to(ROOT).parts):
            return self.send_error(403)
        if not rel.exists() and not Path(path).suffix:
            self.path = "/index.html"
        return super().do_GET()

    def events(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        seen = changes["n"]
        try:
            self.wfile.write(b"retry: 1000\n\n")
            self.wfile.flush()
            while True:
                with cond:
                    cond.wait(timeout=20)
                    n, f = changes["n"], changes["file"]
                if n != seen:
                    seen = n
                    self.wfile.write(f"event: change\ndata: {json.dumps({'file': f})}\n\n".encode())
                else:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    threading.Thread(target=watcher, daemon=True).start()
    print(f"\n  🚀 AstroCastom  →  http://{HOST}:{PORT}/\n")
    Server((HOST, PORT), Handler).serve_forever()
