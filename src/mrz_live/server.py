"""Local demo server (standard library only). It listens on 127.0.0.1 because browsers open the camera only on
https or localhost, and because ID data has no business on a plain http network. For other computers, call
``Reader.read`` from your own https backend and serve ``web/mrz-live.js`` next to it."""
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.resources import files
from urllib.parse import parse_qs, urlsplit

from .fields import MrzError
from .reader import Reader

MAX_BODY = 8 * 1024 * 1024
PAGES = {"/": ("index.html", "text/html"), "/mrz-live.js": ("mrz-live.js", "text/javascript")}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30

    def log_message(self, *args):
        pass                                          # nothing about the documents ends up in a log

    def _send(self, status, body, kind="application/json"):
        body = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if status >= 400:
            self.close_connection = True              # the request body may not have been read
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _local(self):
        """Refuse other host names (DNS rebinding) and requests sent by other web sites."""
        origin = self.headers.get("Origin")
        try:
            hosts = [urlsplit("//" + self.headers.get("Host", "")).hostname]
            hosts += [urlsplit(origin).hostname] if origin else []
        except ValueError:
            hosts = [None]
        if all(h in ("localhost", "127.0.0.1") for h in hosts):
            return True
        self._send(403, {"error": "forbidden", "message": "Local use only."})
        return False

    def do_GET(self):
        if not self._local():
            return
        page = PAGES.get(urlsplit(self.path).path)
        if page:
            self._send(200, files("mrz_live").joinpath("web", page[0]).read_bytes(), page[1])
        else:
            self._send(404, {"error": "not_found", "message": "Not found."})

    def do_POST(self):
        if not self._local():
            return
        url, size = urlsplit(self.path), self.headers.get("Content-Length", "")
        if url.path != "/read" or not size.isdecimal() or not 0 < int(size) <= MAX_BODY:
            self._send(400, {"error": "bad_request", "message": "POST /read with a JPEG or PNG of up to 8 MB."})
            return
        try:
            live = parse_qs(url.query).get("live") == ["1"]
            self._send(200, self.server.reader.read(self.rfile.read(int(size)), live))
        except MrzError as e:
            self._send(503 if e.code == "busy" else 422, {"error": e.code, "message": str(e)})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = sys.platform != "win32"     # on Windows it would let two programs share one port

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], OSError):  # the page was closed while its frame was being read
            super().handle_error(request, client_address)


def make_server(port=8765, reader=None):
    server = Server(("127.0.0.1", port), Handler)
    server.reader = reader or Reader()
    server.reader.warm_up()
    return server
