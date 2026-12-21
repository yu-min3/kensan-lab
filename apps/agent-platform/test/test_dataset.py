import json
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from evaluation.dataset import Reader, snapshot

VERSION = "2025-01-01T00:00:00Z"


def item(key):
    return dict(id=key, datasetId="set", datasetName="sample", input="synthetic",
                expectedOutput="example", metadata={"check": "exact"},
                updatedAt=VERSION, status="ACTIVE")


def result(row, page, count=2):
    return dict(meta=dict(totalPages=2, totalItems=count, page=page, limit=1), data=[row])


class DatasetTest(unittest.TestCase):
    def setUp(self):
        self.rows = [item("b"), item("a")]

    def read(self, *, page, **kwargs):
        return result(self.rows[page-1], page)

    def test_read_only_http(self):
        calls = []
        rows = self.rows

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                url = urlsplit(self.path)
                query = parse_qs(url.query)
                calls.append((self.command, url.path, query))
                page = int(query["page"][0])
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(result(rows[page-1], page)).encode())

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                read = Reader(f"http://127.0.0.1:{server.server_port}", "p", "s")
                got = snapshot(read, "sample", VERSION)
            finally:
                server.shutdown()
                thread.join()
        self.assertEqual([x["id"] for x in got.items], ["a", "b"])
        self.assertEqual(calls, [
            ("GET", "/api/public/dataset-items",
             {"datasetName": ["sample"], "version": [VERSION], "page": [str(n)], "limit": ["100"]})
            for n in (1, 2)
        ])
        self.assertNotIn("synthetic", json.dumps(got.summary()))

    def test_pin(self):
        original = snapshot(self.read, "sample", VERSION)
        self.rows.reverse()
        self.assertEqual(snapshot(self.read, "sample", VERSION, original.digest), original)
        self.rows[0]["expectedOutput"] = "changed"
        with self.assertRaisesRegex(ValueError, "content changed"):
            snapshot(self.read, "sample", VERSION, original.digest)

    def test_bad_item(self):
        for patch in ({"id": "a"}, {"datasetId": "wrong"}, {"input": None},
                      {"updatedAt": "2025-02-01T00:00:00Z"}, {"expectedOutput": None}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                self.rows[0] = {**item("b"), **patch}
                snapshot(self.read, "sample", VERSION)

    def test_missing_or_inconsistent(self):
        for counts in ([3, 3], [2, 3]):
            def missing(*, page, **kwargs):
                return result(self.rows[page-1], page, counts[page-1])
            with self.assertRaises(ValueError):
                snapshot(missing, "sample", VERSION)

    def test_archive(self):
        self.rows[0]["status"] = "ARCHIVED"
        self.assertEqual(snapshot(self.read, "sample", VERSION).items, (self.rows[1],))
