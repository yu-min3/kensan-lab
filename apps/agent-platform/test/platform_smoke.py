# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "grpcio==1.86.0", "opentelemetry-proto==1.46.1", "PyYAML==6.0.3",
#   "boto3==1.44.23",
#   "langfuse==5.3.0", "starlette==1.10.0",
# ]
# ///
"""Run two pinned releases through real local Gateway and Collector processes."""

import argparse
import hashlib
import json
import os
import secrets
import sys
from base64 import b64decode
from collections import Counter
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from uuid import uuid4

import httpx
import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / name) for name in (".", "gateway", "telemetry")]

import test_evaluation as ev
import test_gateway as gw
from evaluation.compare import Target, compare
from evaluation.rules import RULE_NAMES, rule_specs
from registry.compile_registry import compile_registry, subject
from release.pin import build, install
from studio.results import read_comparisons
from test_collector import (
    attributes,
    eventually,
    launch,
    read_archive,
    read_json_lines,
    spans,
)
from test_compare import VERSION, Services

QUESTION = "Synthetic question 0"
PREFIX = "langfuse.observation."


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append(request["model"])
        answer = "synthetic answer" if request.get("instructions") == "Be concise." else "other"
        body = json.dumps(
            {
                "id": "resp_fixture",
                "object": "response",
                "created_at": 1,
                "status": "completed",
                "model": request["model"],
                "output": [
                    {
                        "type": "message",
                        "id": "msg_fixture",
                        "role": "assistant",
                        "status": "completed",
                        "content": [{"type": "output_text", "text": answer, "annotations": []}],
                    }
                ],
                "usage": {"input_tokens": 5, "output_tokens": 1, "total_tokens": 6},
            }
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def register(version):
    doc = yaml.safe_load((ROOT / "registry/example.yaml").read_text())
    original = compile_registry(doc)["agentPlatform"]["releaseInputs"]["research"]
    doc["models"].append({**doc["models"][0], "model": "lab-extra", "upstreamModel": "fixture-extra"})
    app = {
        **doc["agents"][0],
        "agent": "app",
        "service": "app:8000",
        "serviceAccount": "app",
        "route": "POST /agents/app/runs",
        "allowModels": ["lab-small", "lab-extra"],
        "tools": [],
        "prompts": {"answer": f"app/answer@{version}"},
    }
    del app["config"]
    doc["agents"].append(app)
    values = compile_registry(doc)
    assert values["agentPlatform"]["releaseInputs"]["research"] == original
    return values


def prompt(name, version):
    return {
        "name": name,
        "version": version,
        "type": "text",
        "config": {"model": "lab-extra"},
        "prompt": {3: "Answer.", 4: "Be concise."}[version],
    }


def shared_files():
    return {
        path: hashlib.sha256(path.read_bytes()).digest()
        for pattern in ("telemetry/*.yaml", "evaluation/rules.py", "studio/**/*")
        for path in ROOT.glob(pattern)
        if path.is_file() and "__pycache__" not in path.parts
    }


def exercise(root, binaries, addresses, received, live_path, s3):
    before = shared_files()
    key = secrets.token_bytes(32)
    (root / "key").write_bytes(key)
    private, jwks = gw.signing_key(root)
    token = gw.token(private, subject("fixture-agents/app"))
    (root / "token").write_text(token)
    (root / "fixture-provider").mkdir()
    (root / "fixture-provider/api-key").write_text(secrets.token_hex(16))
    with ExitStack() as stack:
        provider = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), Provider))
        provider.calls = []
        Thread(target=provider.serve_forever, daemon=True).start()
        stack.callback(provider.shutdown)
        backend = f"127.0.0.1:{provider.server_port}"
        reporter = gw.token(private, gw.REPORTER)
        (root / "reporter").write_text(reporter)
        results = {}
        targets = []
        for version in (3, 4):
            values = register(version)
            bundle = root / f"release-{version}"
            digest = install(build(values, "app", get=prompt), bundle)
            demo_port, _ = gw.free_ports()
            port, judge = gw.free_ports()
            settings = gw.GatewaySettings(
                gw.ISSUER,
                gw.AUDIENCE,
                jwks,
                root,
                "lab-small",
                "sha256:" + secrets.token_hex(32),
                "127.0.0.1",
                port,
                judge,
                f"http://{backend}/v1",
                otlp_endpoint="http://" + addresses["internal"],
                otlp_protocol="grpc",
            )
            config = gw.compile_gateway(
                values, settings, resolve_backend=lambda _, demo_port=demo_port: f"127.0.0.1:{demo_port}"
            )
            gateway_dir = root / f"gw-{version}"
            gateway_dir.mkdir()
            stack.enter_context(
                gw.gateway_process(binaries / "agentgateway", gateway_dir, config, settings)
            )
            process = launch(
                stack,
                root,
                f"app-{version}",
                ["node", str(ROOT / "demo/server.mjs")],
                {
                    "PATH": os.environ["PATH"],
                    "DEMO_PORT": str(demo_port),
                    "MODEL_GATEWAY_ORIGIN": f"http://127.0.0.1:{port}",
                    "WORKLOAD_TOKEN_FILE": str(root / "token"),
                    "AGENT_RELEASE_FILE": str(bundle),
                    "AGENT_RELEASE_SHA256": digest,
                    "APP_OTLP_HTTP": "http://" + addresses["trusted"] + "/v1/traces",
                    "TURN_EVALUATION_ALLOWED": "true",
                    "TURN_DELEGATION_KEY_FILE": str(root / "key"),
                },
            )
            gw.wait_for_listener(process, demo_port)
            target = Target(f"http://127.0.0.1:{port}/agents/app/runs", digest, root / "reporter")
            online = httpx.post(
                target.url,
                json={"input": QUESTION},
                trust_env=False,
                headers={
                    "Authorization": f"Bearer {reporter}",
                    "X-Chat-Id": str(uuid4()),
                    "X-Lab-Eval": "opt-in",
                },
            )
            online.raise_for_status()
            assert online.headers["X-Agent-Release"] == digest
            results[online.headers["X-Trace-Id"]] = (version, "online", online.json()["output"], digest)
            targets.append(target)
        service = Services(stack, "regression")
        report = compare(service.lf, service.fixed, "regression", *targets, key)
        assert report["status"] == "complete", report
        assert report["attempted"] == 12 and len(service.scores) == 12
        for version, run in enumerate(report["runs"], start=3):
            service.save_for_rescore(run["experiment_id"])
            for item in service.saved[run["experiment_id"]]:
                results[item["traceId"]] = (version, "experiment", item["output"], run["agent_release"])
        assert len(results) == 14 and provider.calls == ["fixture-extra"] * 14
        rows = []

        def delivered():
            rows.extend(ev.observations(received))
            return len(rows) >= 3 * len(results)

        eventually("14 turns including child spans", delivered)

        def all_spans(documents):
            values = spans(documents)
            return values if len(values) >= 7 * len(results) else None

        live = eventually("live", lambda: all_spans(read_json_lines(live_path)))
        raw = eventually("raw", lambda: all_spans(read_archive(s3, root)))
        assert Counter(s["traceId"] for s in live) == {trace: 7 for trace in results}
        assert Counter(s["name"] for s in live) == {
            "POST": 28,
            "POST /agents/app/runs": 14,
            "POST /v1/responses": 14,
            "agent.turn": 14,
            "agent.run": 14,
            "model.call": 14,
        }
        assert len({s["spanId"] for s in live}) == len(live)
        assert Counter((s["traceId"], s["spanId"]) for s in live) == Counter(
            (s["traceId"], s["spanId"]) for s in raw
        )
        for records in (live, raw):
            data = json.dumps(records)
            assert all(value not in data for value in (QUESTION, "synthetic answer", token, reporter))
        print(f"live={len(live)} raw={len(raw)}")
        verify(rows, results)
        verify_studio(rows, service)
        assert before == shared_files()


def verify(rows, results):
    filters = rule_specs(["synthetic"])[RULE_NAMES["online"]]["filter"]
    assert len(rows) == 3 * len(results)
    for trace, (version, purpose, answer, digest) in results.items():
        spans = [s for s in rows if b64decode(s["traceId"]).hex() == trace]
        assert len(spans) == 3
        fields = [attributes(s) for s in spans]
        matches = [
            f
            for f in fields
            if all(f.get(PREFIX + "metadata." + item["key"]) == item["value"] for item in filters)
        ]
        assert len(matches) == int(purpose == "online")
        if matches:
            assert matches[0]["langfuse.release"] == "app@" + digest
            assert matches[0][PREFIX + "output"] == answer
        else:
            assert all(PREFIX + "output" not in f for f in fields)
        (generation,) = [f for f in fields if f[PREFIX + "type"] == "generation"]
        assert generation[PREFIX + "metadata.model_requested"] == "lab-extra"
        assert generation[PREFIX + "prompt.name"] == "app/answer"
        assert generation[PREFIX + "prompt.version"] == str(version)
        assert answer == ("synthetic answer" if version == 4 else "other")


def observation(span):
    """Translate captured OTLP to the synthetic public Observation response."""
    fields = attributes(span)
    return {
        "id": b64decode(span["spanId"]).hex(),
        "traceId": b64decode(span["traceId"]).hex(),
        "parentObservationId": b64decode(span.get("parentSpanId", "")).hex(),
        "type": fields[PREFIX + "type"].upper(),
        "startTime": VERSION,
        "model": fields.get(PREFIX + "model.name"),
        "promptName": fields.get(PREFIX + "prompt.name"),
        "promptVersion": int(fields.get(PREFIX + "prompt.version", 0)),
    }


def verify_studio(rows, service):
    class Captured:
        def pages(self, path, **query):
            if path == "experiment-items":
                return [item for items in service.saved.values() for item in items]
            if path == "v3/scores":
                return [
                    {
                        **score,
                        "source": "API",
                        "updatedAt": VERSION,
                        "subject": {
                            "kind": "observation",
                            "id": score["observationId"],
                            "traceId": score["traceId"],
                        },
                    }
                    for score in service.scores
                ]
            assert path == "v2/observations"
            return [observation(row) for row in rows]

        def observation_url(self, trace, observation):
            return f"/{trace}/{observation}"

    (comparison,) = read_comparisons(Captured(), VERSION)
    assert len(comparison["cases"]) == 6
    for case in comparison["cases"]:
        for variant, version in (("baseline", 3), ("candidate", 4)):
            side = case["sides"][variant]
            (score,) = side["scores"]["contract_pass"]
            assert score == {"value": int(version == 4), "version": "contract-v1"}
            assert side["models"] == ["fixture-extra"], side["models"]
            (prompt,) = side["prompts"]
            assert (prompt["name"], prompt["version"]) == ("app/answer", version)
            assert prompt["url"].startswith("/" + side["trace"] + "/")
            if case == comparison["cases"][0]:
                print(variant, score, side["url"], "app/answer", version)
    print("2 online turns, 12 fixed items, 42 collector observations, 12 linked code scores")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--bin-dir", type=Path, required=True)
    bins = parser.parse_args().bin_dir.resolve()
    with TemporaryDirectory() as tmp:
        directory = Path(tmp)
        with ev.evaluation_stack(bins / "otelcol-contrib", directory, rustfs=bins / "rustfs") as services:
            addresses, received, live, _, s3 = services
            exercise(directory, bins, addresses, received, live, s3)
