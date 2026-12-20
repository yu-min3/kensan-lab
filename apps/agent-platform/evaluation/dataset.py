"""Read a pinned, text-only Langfuse Dataset. No authoring or seed path."""

import argparse
import base64
import hashlib
import json
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None  # Never forward project credentials across redirects.


class Reader:
    def __init__(self, base_url, public_key, secret_key):
        url = urlsplit(base_url)
        local = url.hostname in ("127.0.0.1", "localhost", "::1")
        if not url.hostname or url.username or url.query or url.fragment:
            raise ValueError("expected Langfuse base URL")
        if url.scheme != "https" and not (local and url.scheme == "http"):
            raise ValueError("use HTTPS or a loopback port forward")
        if not public_key or not secret_key:
            raise ValueError("missing project credentials")
        self.base = base_url.rstrip("/") + "/api/public/dataset-items?"
        self.auth = base64.b64encode(f"{public_key}:{secret_key}".encode()).decode()
        self.client = build_opener(NoRedirect())

    def __call__(self, **query):
        request = Request(self.base + urlencode(query), headers={
            "Authorization": "Basic " + self.auth, "Accept": "application/json"
        })
        with self.client.open(request, timeout=20) as response:
            return json.load(response)


@dataclass(frozen=True)
class Snapshot:
    name: str
    version: str
    digest: str
    items: tuple[dict, ...]

    def summary(self):
        return dict(dataset=self.name, version=self.version,
                    sha256=self.digest, count=len(self.items))


def timestamp(value):
    date = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if date.tzinfo is None or date.utcoffset().total_seconds() != 0:
        raise ValueError("expected a UTC timestamp")
    return date


def snapshot(read, name, version, expected=None):
    """Fetch every page at one UTC instant. Reject drift before inference."""
    at = timestamp(version)
    if not name.strip() or at > datetime.now(timezone.utc):
        raise ValueError("expected a dataset and a past version")
    rows = {}
    page = 1
    totals = None
    dataset_id = None
    while True:
        result = read(datasetName=name, version=version, page=page, limit=100)
        meta = result["meta"]
        counts = meta["totalPages"], meta["totalItems"]
        if meta["page"] != page or (totals is not None and counts != totals):
            raise ValueError("inconsistent pagination")
        totals = counts
        pages, count = counts
        if not result["data"] or page > pages or count < pages:
            raise ValueError("incomplete or empty dataset")
        for row in result["data"]:
            key = row["id"]
            if not isinstance(key, str) or not key or key in rows:
                raise ValueError("invalid or duplicate item ID")
            if not row["datasetId"] or row["datasetName"] != name:
                raise ValueError("wrong dataset")
            dataset_id = dataset_id or row["datasetId"]
            if row["datasetId"] != dataset_id:
                raise ValueError("mixed datasets")
            if timestamp(row["updatedAt"]) > at or (
                row.get("version") and timestamp(row["version"]) > at
            ):
                raise ValueError("item newer than requested snapshot")
            if row["status"] not in ("ACTIVE", "ARCHIVED"):
                raise ValueError("unexpected status")
            rows[key] = row
        if page == pages:
            break
        page += 1
    if len(rows) != count:
        raise ValueError("missing dataset items")
    items = tuple(rows[key] for key in sorted(rows) if rows[key]["status"] == "ACTIVE")
    if not items:
        raise ValueError("no active items")
    for item in items:
        if not isinstance(item["input"], str) or not item["input"].strip():
            raise ValueError("expected a text input")
        if item["expectedOutput"] is None or item.get("mediaReferences"):
            raise ValueError("expected a reference answer and no media")
    fields = ("datasetId", "id", "input", "expectedOutput", "metadata")
    content = [{k: item[k] for k in fields} for item in items]
    raw = json.dumps(content, sort_keys=True, separators=(",", ":"), allow_nan=False)
    digest = hashlib.sha256(raw.encode()).hexdigest()
    if expected is not None and digest != expected:
        raise ValueError("dataset content changed")
    return Snapshot(name, version, digest, items)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("name")
    parser.add_argument("version")
    parser.add_argument("--sha256")
    args = parser.parse_args()
    reader = Reader(os.environ["LANGFUSE_BASE_URL"], os.environ["LANGFUSE_PUBLIC_KEY"],
                    os.environ["LANGFUSE_SECRET_KEY"])
    print(json.dumps(snapshot(reader, args.name, args.version, args.sha256).summary()))
