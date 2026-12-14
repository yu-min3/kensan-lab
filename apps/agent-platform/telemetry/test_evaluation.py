# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "grpcio==1.86.0",
#   "opentelemetry-proto==1.46.1",
# ]
# ///
"""Exercise Langfuse OTLP projection against an instrumented HTTP receiver."""

import argparse
from base64 import b64decode
from collections import Counter
from contextlib import ExitStack, contextmanager
import gzip
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from queue import Queue
import tempfile
from threading import Thread

from google.protobuf.json_format import MessageToDict
import grpc
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest
from opentelemetry.proto.collector.trace.v1.trace_service_pb2_grpc import TraceServiceStub

from test_collector import (
    HERE, PRIVATE, attr, attributes, eventually, fixture, ids, launch, local_endpoints,
    read_json_lines, request_http, send, span_id,
)


AUTHORIZATION = "Basic local-test"


def start_evaluation_sink(stack):
    received = Queue()

    class OTLPHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = self.rfile.read(int(self.headers["Content-Length"]))
            if self.headers.get("Content-Encoding") == "gzip":
                payload = gzip.decompress(payload)
            request = ExportTraceServiceRequest.FromString(payload)
            received.put((self.path, dict(self.headers.items()), MessageToDict(request)))
            self.send_response(200)
            self.send_header("Content-Type", "application/x-protobuf")
            self.end_headers()

        def log_message(self, *_):
            pass

    server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", 0), OTLPHandler))
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    stack.callback(thread.join, 5)
    stack.callback(server.shutdown)
    return f"127.0.0.1:{server.server_port}", received


def observations(received):
    result = []
    while not received.empty():
        path, headers, payload = received.get_nowait()
        assert path == "/api/public/otel/v1/traces"
        headers = {key.lower(): value for key, value in headers.items()}
        assert headers["authorization"] == AUTHORIZATION
        assert headers["x-langfuse-ingestion-version"] == "4"
        assert PRIVATE not in json.dumps(payload)
        result.extend(
            span
            for resource in payload["resourceSpans"]
            for scope in resource["scopeSpans"]
            for span in scope["spans"]
        )
    return result


def projection_fixture(index, name, *, parent=None, **fields):
    request = fixture(index, phase=1, parent=parent)
    span = request.resource_spans[0].scope_spans[0].spans[0]
    span.name = name
    span.ClearField("attributes")
    is_final = name == "agent.turn"
    values = {
        "lab.turn.id": "synthetic-turn", "lab.agent.id": "synthetic-agent", "lab.agent.release": "r1",
        "lab.role": "final" if is_final else "child", "lab.purpose": "online", "lab.outcome": "success",
        "lab.evaluation_allowed": True, "lab.body_allowed": not is_final,
        "lab.eval.question": "Synthetic question" if is_final else PRIVATE,
        "lab.eval.answer": f"password={PRIVATE}" if is_final else PRIVATE,
        "lab.body.question": PRIVATE, "lab.body.answer": PRIVATE,
        "langfuse.observation.input": PRIVATE, "langfuse.trace.input": PRIVATE,
        "gen_ai.prompt": PRIVATE, "gen_ai.tool.call.arguments": PRIVATE,
    }
    attr(span, {key: value for key, value in (values | fields).items() if value is not None})
    return request


def assert_observations(spans, expected_ids):
    # OTLP/HTTP protobuf arrived over the wire. Protobuf JSON here uses base64 IDs.
    def identifier(value):
        return b64decode(value).hex()

    assert Counter(identifier(span["spanId"]) for span in spans) == Counter(expected_ids)
    by_id = {int(identifier(span["spanId"]), 16): span for span in spans}
    assert {identifier(span["traceId"]) for span in spans} == {"0" * 31 + "1"}
    assert [int(identifier(by_id[index]["parentSpanId"]), 16) for index in range(2, 8)] == [1, 2, 2, 2, 1, 2]
    assert all(not span.get("events") and not span.get("links") and not span.get("traceState") for span in spans)
    values = {index: attributes(span) for index, span in by_id.items()}
    prefix = "langfuse.observation."
    assert [values[index][prefix + "type"] for index in range(1, 8)] == [
        "agent", "agent", "generation", "generation", "tool", "agent", "generation",
    ]
    assert {index for index, fields in values.items() if prefix + "output" in fields} == {1}
    assert {index for index, fields in values.items() if prefix + "input" in fields} == {1}
    assert values[1][prefix + "input"] == "Synthetic question"
    assert values[1][prefix + "output"] == "[REDACTED]"
    assert values[1]["langfuse.release"] == "synthetic-agent@r1"
    assert all("langfuse.release" not in values[index] for index in range(2, 8))
    assert [(values[i][prefix + "prompt.name"], values[i][prefix + "prompt.version"]) for i in (3, 4)] == [
        ("plan", "2"), ("answer", "3"),
    ]
    assert all(any(item["key"] == prefix + "prompt.version" and "intValue" in item["value"]
                   for item in by_id[i]["attributes"]) for i in (3, 4))
    assert all(key not in values[7] for key in (prefix + "prompt.name", prefix + "prompt.version", prefix + "model.name"))
    assert not any("usage" in key for key in values[7])
    assert values[3][prefix + "metadata.model_requested"] == "synthetic-alias"
    assert values[3][prefix + "model.name"] == "synthetic-model"
    assert values[3]["gen_ai.usage.input_tokens"] == "6"
    assert values[5][prefix + "metadata.tool_name"] == "synthetic-search"
    assert not any("model" in key or "usage" in key or "prompt" in key or "release" in key for key in values[6])
    eligible = {
        index for index, fields in values.items()
        if all(fields.get(prefix + "metadata." + key) == value for key, value in {
            "role": "final", "purpose": "online", "outcome": "success", "evaluation_allowed": "true",
        }.items())
    }
    assert eligible == {1}
    for index, parent in [(20, 99), (21, 20)]:
        assert values[index][prefix + "metadata.role"] == "child"
        assert values[index][prefix + "metadata.purpose"] == "experiment"
        assert int(identifier(by_id[index]["parentSpanId"]), 16) == parent
        assert "langfuse.release" not in values[index]


@contextmanager
def evaluation_stack(collector, directory, *, rustfs=None):
    addresses = local_endpoints("internal", "trusted", "health", "metrics", "live", "s3")
    spool = directory / "queue"
    spool.mkdir()
    live = directory / "live.jsonl"
    output = directory / "sink.json"
    output.write_text(json.dumps({
        "receivers": {"otlp": {"protocols": {"grpc": {"endpoint": addresses["live"]}}}},
        "exporters": {"file": {"path": str(live)}},
        "service": {"telemetry": {"metrics": {"level": "none"}}, "pipelines": {
            "traces": {"receivers": ["otlp"], "exporters": ["file"]},
        }},
    }))
    with ExitStack() as stack:
        endpoint, received = start_evaluation_sink(stack)
        env = {
            "PATH": os.environ["PATH"], "HOME": str(directory), "AWS_EC2_METADATA_DISABLED": "true",
            "AWS_ACCESS_KEY_ID": "test-archive", "AWS_SECRET_ACCESS_KEY": "local-test",
            "OTEL_INTERNAL_ENDPOINT": addresses["internal"], "OTEL_TRUSTED_ENDPOINT": addresses["trusted"],
            "OTEL_HEALTH_ENDPOINT": addresses["health"], "OTEL_METRICS_PORT": addresses["metrics"].rsplit(":", 1)[1],
            "LIVE_OTLP_ENDPOINT": addresses["live"], "LIVE_OTLP_INSECURE": "true",
            "RAW_QUEUE_DIR": str(spool), "RAW_S3_ENDPOINT": "http://127.0.0.1:1",
            "EVAL_OTLP_ENDPOINT": f"http://{endpoint}/api/public/otel", "EVAL_OTLP_AUTHORIZATION": AUTHORIZATION,
        }
        s3 = None
        if rustfs:
            from test_collector import BUCKET, local_store
            s3, start = local_store(stack, directory, rustfs, addresses, env)
            start()
            s3.create_bucket(Bucket=BUCKET)
        launch(stack, directory, "live", [str(collector), "--config", str(output)], env)
        relay = launch(stack, directory, "collector", [
            str(collector), "--config", str(HERE / "collector.yaml"), "--config", str(HERE / "evaluation.yaml"),
        ], env)
        eventually("Collector health", lambda: request_http(addresses["health"], "/")[0] == 200)
        yield addresses, received, live, relay, s3


def run(collector, directory):
    with ExitStack() as stack, evaluation_stack(collector, directory) as (addresses, received, live, relay, _):
        channel = stack.enter_context(grpc.insecure_channel(addresses["internal"]))
        stub = TraceServiceStub(channel)

        def post(index, name="agent.turn", *, trusted=True, parent=None, **values):
            send(stub, addresses["trusted"], projection_fixture(index, name, parent=parent, **values), trusted=trusted)

        post(1)
        post(2, "agent.run", parent=1)
        post(3, "model.call", parent=2, **{
            "lab.prompt.name": "plan", "lab.prompt.version": 2, "gen_ai.request.model": "synthetic-alias",
            "gen_ai.response.model": "synthetic-model", "gen_ai.usage.input_tokens": 6,
        })
        post(4, "model.call", parent=2, **{"lab.prompt.name": "answer", "lab.prompt.version": 3})
        post(5, "tool.call", parent=2, **{"gen_ai.tool.name": "synthetic-search"})
        post(6, "agent.run", parent=1, **{"lab.agent.id": "codex", "lab.agent.release": None})
        post(7, "model.call", parent=2, **{
            "lab.prompt.name": "malformed", "lab.prompt.version": "3", "gen_ai.response.model": "",
            "gen_ai.usage.input_tokens": -1, "gen_ai.usage.output_tokens": "2",
        })
        post(8, trusted=False)
        post(9, "model.call", trusted=False, parent=2)
        post(10, **{"lab.evaluation_allowed": False})
        post(11, **{"lab.evaluation_allowed": "true"})
        post(12, **{"lab.outcome": "failed"})
        post(13, **{"lab.outcome": "incomplete"})
        post(14, **{"lab.purpose": "experiment"})
        post(15, **{"lab.purpose": "judge"})
        post(16, **{"lab.eval.question": "\t "})
        post(17, **{"lab.eval.answer": None})
        post(18, "model.call")
        post(19, "tool.call.extra", parent=2)

        post(20, parent=99, **{"lab.purpose": "experiment"})
        post(21, "model.call", parent=20, **{"lab.purpose": "experiment"})
        expected_live = {span_id(index) for index in range(1, 22)}
        expected_evaluation = {span_id(index) for index in (*range(1, 8), 20, 21)}
        eventually("all 21 spans in live pipeline", lambda: expected_live <= ids(read_json_lines(live)))
        collected = []

        def check_evaluation():
            collected.extend(observations(received))
            return len(collected) >= len(expected_evaluation)

        eventually("eligible spans in evaluation pipeline", check_evaluation)
        relay.terminate()
        assert relay.wait(15) == 0
        collected.extend(observations(received))
        assert_observations(collected, expected_evaluation)

    print("PASS live=21, eval=9 (4 Agent, 4 Generation, 1 Tool), final=1, internal spoofed=0, child bodies=0")
    print("Prompt links: 03 → plan v2; 04 → answer v3; both children of 02. Codex release, model, usage and prompt absent.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bin-dir", required=True, type=Path, help="Directory with otelcol-contrib")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="agent-platform-evaluation-") as tmp:
        directory = Path(tmp)
        try:
            run((args.bin_dir / "otelcol-contrib").resolve(), directory)
        except Exception:
            for log in sorted(directory.glob("*.log")):
                print(log.name, log.read_text()[-5000:])
            raise
