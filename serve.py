#!/usr/bin/env python3
"""Dev-сервер для систем без Node: статика + SPA-фолбек + живе оновлення (SSE).

    python3 serve.py            → http://localhost:4321
    PORT=8080 python3 serve.py
"""
import http.server
import json
import os
import socketserver
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", 4321))
HOST = os.environ.get("HOST", "localhost")
WATCH = ["src", "astro", "public"]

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

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/__astro/events":
            return self.events()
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
