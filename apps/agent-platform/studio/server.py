"""Serve Evaluation Studio and its projected, read-only results API."""

import argparse
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from evaluation.dataset import timestamp

from .results import LangfuseReader, read_comparisons

HERE = Path(__file__).resolve().parent
ASSETS = {
    "/": (HERE / "index.html", "text/html"),
    "/studio.css": (HERE / "studio.css", "text/css"),
    "/studio.js": (HERE / "studio.js", "text/javascript"),
    "/tokens.css": (HERE.parents[2] / "packages/design-tokens/tokens.css", "text/css"),
}


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, body, content_type="application/json", headers=None):
        self.send_response(status)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'self'; style-src 'self'; "
                         "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        if self.headers.get("Host") not in self.server.allowed_hosts:
            return self.respond(403, b'{}')
        if self.path in ASSETS:
            path, content_type = ASSETS[self.path]
            return self.respond(200, path.read_bytes(), content_type)
        if self.path != "/data":
            return self.respond(404, b'{}')
        try:
            comparisons = read_comparisons(self.server.reader, self.server.since)
            body = json.dumps({"since": self.server.since, "comparisons": comparisons}, allow_nan=False).encode()
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
            # Upstream error bodies can include request details.
            self.log_error("Langfuse comparison read failed (%s)", type(error).__name__)
            return self.respond(502, b'{"error":"comparison_data_unavailable"}')
        self.respond(200, body)

    def method_not_allowed(self):
        self.respond(405, b'{}', headers={"Allow": "GET"})

    do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = method_not_allowed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", required=True, help="lower bound as an ISO 8601 UTC timestamp")
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18081)
    parser.add_argument("--host", action="append", help="allowed Host header, including a nonstandard port")
    args = parser.parse_args()
    if args.bind != "127.0.0.1" and not args.host:
        parser.error("a non-loopback listener requires an explicit --host")
    try:
        since = timestamp(args.since).isoformat().replace("+00:00", "Z")
        reader = LangfuseReader(
            os.environ["LANGFUSE_BASE_URL"], os.environ["LANGFUSE_PUBLIC_KEY"],
            os.environ["LANGFUSE_SECRET_KEY"], os.environ["LANGFUSE_PROJECT_ID"],
            ui_base=os.environ.get("LANGFUSE_UI_URL"),
        )
    except (KeyError, ValueError) as error:
        parser.error(str(error))
    with ThreadingHTTPServer((args.bind, args.port), Handler) as server:
        server.allowed_hosts = set(args.host or (f"127.0.0.1:{server.server_port}", f"localhost:{server.server_port}"))
        server.reader = reader
        server.since = since
        server.serve_forever()


if __name__ == "__main__":
    main()
