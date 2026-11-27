"""Local web server for development and tests: serves the repository root (the editor is at
/web/, test pages at /tests/pages/), without caching, with the right types for modules and
WebAssembly. Usage: python3 tools/serve.py [port]   (default 8790)"""
import http.server, pathlib, sys, functools

ROOT = pathlib.Path(__file__).resolve().parent.parent

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript",
                      ".wasm": "application/wasm", ".json": "application/json", ".woff2": "font/woff2", ".webm": "video/webm", ".mp4": "video/mp4",
                      ".svg": "image/svg+xml", ".vtt": "text/vtt", ".srt": "text/plain"}
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()
    def log_message(self, *a): pass

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8790
    http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=str(ROOT))).serve_forever()
