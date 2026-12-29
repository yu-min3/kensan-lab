"""Minimal in-cluster Kubernetes API client (stdlib only)."""

import json
import os
import ssl
import urllib.error
import urllib.request
from datetime import datetime, timezone

from .decide import CYCLES_ANNOTATION, NodeView

SA = "/var/run/secrets/kubernetes.io/serviceaccount"


class Conflict(Exception):
    """The node changed since it was read (resourceVersion mismatch)."""


def parse_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def node_view(obj):
    ready = next(c for c in obj["status"]["conditions"] if c["type"] == "Ready")
    raw = obj["metadata"].get("annotations", {}).get(CYCLES_ANNOTATION, "[]")
    try:
        cycles = tuple(parse_time(t) for t in json.loads(raw))
    except (ValueError, TypeError):
        cycles = ()
    return NodeView(
        name=obj["metadata"]["name"],
        ready=ready["status"] == "True",
        ready_since=parse_time(ready["lastTransitionTime"]),
        unschedulable=bool(obj["spec"].get("unschedulable")),
        cycles=cycles,
    )


def cycles_patch(resource_version, cycles):
    # Including resourceVersion makes the API reject the patch with 409 when
    # another writer changed the node first, so only one instance acts.
    value = json.dumps([c.astimezone(timezone.utc).isoformat() for c in cycles])
    return {"metadata": {"resourceVersion": resource_version,
                         "annotations": {CYCLES_ANNOTATION: value}}}


class Kube:
    def __init__(self):
        host = os.environ["KUBERNETES_SERVICE_HOST"]
        port = os.environ["KUBERNETES_SERVICE_PORT"]
        self.base = f"https://{host}:{port}"
        self.ctx = ssl.create_default_context(cafile=f"{SA}/ca.crt")

    def _call(self, method, path, body=None, content_type="application/json"):
        with open(f"{SA}/token") as f:
            token = f.read().strip()
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Authorization", f"Bearer {token}")
        if data is not None:
            req.add_header("Content-Type", content_type)
        with urllib.request.urlopen(req, context=self.ctx, timeout=10) as resp:
            raw = resp.read()
        return json.loads(raw) if raw.startswith(b"{") else raw.decode()

    def healthy(self):
        try:
            return self._call("GET", "/readyz") == "ok"
        except (OSError, urllib.error.URLError):
            return False

    def get_node(self, name):
        try:
            return self._call("GET", f"/api/v1/nodes/{name}")
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            raise

    def record_cycles(self, name, resource_version, cycles):
        try:
            self._call("PATCH", f"/api/v1/nodes/{name}",
                       cycles_patch(resource_version, cycles),
                       "application/merge-patch+json")
        except urllib.error.HTTPError as e:
            if e.code == 409:
                raise Conflict(name) from e
            raise

    def event(self, node, reason, message, warning=False):
        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        body = {
            "metadata": {"generateName": f"{node}.node-recovery."},
            "involvedObject": {"kind": "Node", "name": node},
            "reason": reason,
            "message": message,
            "type": "Warning" if warning else "Normal",
            "source": {"component": "node-recovery"},
            "firstTimestamp": now,
            "lastTimestamp": now,
            "count": 1,
        }
        try:
            self._call("POST", "/api/v1/namespaces/default/events", body)
        except (OSError, urllib.error.URLError):
            pass  # Events are best effort; the log line is the record.
