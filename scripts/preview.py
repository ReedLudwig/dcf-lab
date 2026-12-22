"""Preview the site on this PC with the live site's current data.

    python scripts/preview.py            # then open http://localhost:8790
    python scripts/preview.py --local    # use this folder's data/ instead (after a test run)

Pages, scripts and styles come from this folder; anything under /data/ is read from the
published site and kept in memory for 10 minutes. Nothing is written to disk. Standard
library only.
"""
import argparse
import http.server
import os
import re
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIVE = "https://reedludwig.github.io/dcf-lab"
KEEP_S = 600
SAFE = re.compile(r"/data/(history/)?[A-Za-z0-9_\-]+\.json")

_cache, _lock = {}, threading.Lock()


def live(path):
    """(status, body) for a published data file."""
    with _lock:
        hit = _cache.get(path)
    if hit and time.time() - hit[0] < KEEP_S:
        return hit[1], hit[2]
    try:
        req = urllib.request.Request(LIVE + path, headers={"User-Agent": "DCF Lab preview"})
        with urllib.request.urlopen(req, timeout=30) as r:
            status, body = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, body = e.code, b""
    except OSError:
        return 502, b""
    with _lock:
        _cache[path] = (time.time(), status, body)
    return status, body


class Handler(http.server.SimpleHTTPRequestHandler):
    use_local = False
    protocol_version = "HTTP/1.1"  # keep connections open; closing after each large file made Windows reset them

    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(ROOT), **k)

    def do_GET(self):
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        if path.startswith("/data/") and not self.use_local:
            if not SAFE.fullmatch(path):
                return self.send_error(404)
            status, body = live(path)
            if status != 200:
                return self.send_error(status)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return self.wfile.write(body)
        return super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # always show the latest edit
        super().end_headers()

    def log_message(self, *a):
        pass


def main():
    ap = argparse.ArgumentParser(description="Preview DCF Lab locally with live data")
    ap.add_argument("--port", type=int, default=int(os.environ.get("PORT") or 8790))
    ap.add_argument("--local", action="store_true", help="read this folder's data/ instead of the live data")
    args = ap.parse_args()
    Handler.use_local = args.local
    print(f"http://localhost:{args.port}  ({'local data/' if args.local else 'live data'}; Ctrl+C stops it)", flush=True)
    http.server.ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
