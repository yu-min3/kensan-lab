# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "boto3==1.44.23",
#   "duckdb==2.0.1",
#   "grpcio==1.86.0",
#   "opentelemetry-proto==1.46.1",
# ]
# ///
"""Exercise the shipped Collector config against a private local RustFS process."""

import argparse
from collections import Counter
from contextlib import ExitStack
from datetime import datetime, timezone
import gzip
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import time

from google.protobuf.json_format import MessageToDict
import grpc
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest
from opentelemetry.proto.collector.trace.v1.trace_service_pb2_grpc import TraceServiceStub


HERE = Path(__file__).resolve().parent
BUCKET = "test-trace-archive"
PREFIX = "raw/v1/traces/"
PRIVATE = "synthetic-private-marker"
BODY_FIELDS = {"lab.body.question", "lab.body.answer"}


def local_endpoints(*names):
    with ExitStack() as stack:
        listeners = [stack.enter_context(socket.socket()) for _ in names]
        for listener in listeners:
            listener.bind(("127.0.0.1", 0))
        return {name: f"127.0.0.1:{listener.getsockname()[1]}" for name, listener in zip(names, listeners)}


def launch(stack, directory, name, command, env):
    log_file = stack.enter_context((directory / f"{name}.log").open("ab"))
    process = subprocess.Popen(command, cwd=directory, env=env, stdout=log_file, stderr=subprocess.STDOUT)

    def stop():
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(5)

    stack.callback(stop)
    return process


def eventually(description, check, seconds=30):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            result = check()
            if result:
                return result
        except (OSError, json.JSONDecodeError):
            pass
        time.sleep(0.1)
    raise AssertionError(f"Timed out waiting for {description}")


def request_http(endpoint, path, payload=None):
    connection = HTTPConnection(endpoint, timeout=2)
    try:
        if payload is None:
            connection.request("GET", path)
        else:
            connection.request("POST", path, json.dumps(payload), {"Content-Type": "application/json"})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def attr(container, fields):
    for key, value in fields.items():
        attribute = container.attributes.add(key=key)
        if isinstance(value, bool):
            attribute.value.bool_value = value
        elif isinstance(value, int):
            attribute.value.int_value = value
        else:
            attribute.value.string_value = value


def span_id(index):
    return index.to_bytes(8, "big").hex()


def fixture(index, *, phase, service=None, permission=None, evaluation=None, status=200, parent=None, body=PRIVATE):
    request = ExportTraceServiceRequest()
    resource = request.resource_spans.add().resource
    attr(resource, {"service.name": service or "unregistered-service", "resource.private": PRIVATE})
    scope_spans = request.resource_spans[0].scope_spans.add()
    scope_spans.scope.name = "synthetic-instrumentation"
    attr(scope_spans.scope, {"scope.private": PRIVATE})
    start = time.time_ns()
    span = scope_spans.spans.add(
        trace_id=phase.to_bytes(16, "big"), span_id=bytes.fromhex(span_id(index)),
        name="demo.turn" if evaluation else f"unknown.operation?token={PRIVATE}",
        start_time_unix_nano=start, end_time_unix_nano=start + 1_000_000,
        trace_state=f"vendor={PRIVATE}",
    )
    if parent is not None:
        span.parent_span_id = bytes.fromhex(span_id(parent))
    span.status.code = 2 if status >= 400 else 1
    span.status.message = PRIVATE
    link = span.links.add(trace_id=span.trace_id, span_id=span.span_id, trace_state=f"vendor={PRIVATE}")
    attr(link, {"link.private": PRIVATE})
    event = span.events.add(name=PRIVATE, time_unix_nano=start)
    attr(event, {"exception.message": PRIVATE, "exception.type": "SyntheticError"})
    attr(span, {
        "http.route": f"/synthetic?secret={PRIVATE}", "http.response.status_code": status,
        "http.request.header.authorization": PRIVATE, "http.request.header.cookie": PRIVATE,
        "url.full": f"https://example.invalid/synthetic?secret={PRIVATE}", "url.query": PRIVATE,
        "gen_ai.request.model": "synthetic-model", "gen_ai.input.messages": PRIVATE,
        "lab.body.question": body, "lab.body.answer": body, "lab.body.instructions": PRIVATE,
        "lab.eval.question": PRIVATE, "lab.eval.answer": PRIVATE,
    })
    if permission is not None:
        attr(span, {"lab.body_allowed": permission})
    if evaluation is not None:
        attr(span, {"lab.evaluation": evaluation, "lab.route": "synthetic"})
    return request


def send(grpc_stub, trusted_endpoint, payload, *, trusted=False):
    if trusted:
        # Protobuf JSON uses base64 for bytes. OTLP/HTTP JSON uses hex for IDs.
        document = MessageToDict(payload)
        scope = payload.resource_spans[0].scope_spans[0]
        span = scope.spans[0]
        record = document["resourceSpans"][0]["scopeSpans"][0]["spans"][0]
        record["traceId"] = span.trace_id.hex()
        record["spanId"] = span.span_id.hex()
        if span.parent_span_id:
            record["parentSpanId"] = span.parent_span_id.hex()
        record["links"][0]["traceId"] = span.links[0].trace_id.hex()
        record["links"][0]["spanId"] = span.links[0].span_id.hex()
        record["status"]["code"] = span.status.code
        status, body = request_http(trusted_endpoint, "/v1/traces", document)
        assert status == 200, (status, body)
        assert not json.loads(body or "{}").get("partialSuccess", {}).get("rejectedSpans")
    else:
        assert not grpc_stub.Export(payload, timeout=3).partial_success.rejected_spans


def read_json_lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def spans(documents):
    return [
        span
        for document in documents
        for resource in document["resourceSpans"]
        for scope in resource["scopeSpans"]
        for span in scope["spans"]
    ]


def ids(documents):
    return {span["spanId"] for span in spans(documents)}


def attributes(span):
    return {attr["key"]: next(iter(attr["value"].values())) for attr in span.get("attributes", [])}


def read_archive(s3, directory):
    documents = []
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=PREFIX):
        for obj in page.get("Contents", []):
            date, filename = obj["Key"].removeprefix(PREFIX).split("/")
            assert date == f"dt={datetime.now(timezone.utc):%Y-%m-%d}" or date == f"dt={obj['LastModified']:%Y-%m-%d}"
            assert filename.endswith(".json.gz"), filename
            data = s3.get_object(Bucket=BUCKET, Key=obj["Key"])["Body"].read()
            (directory / filename).write_bytes(data)
            documents.append(json.loads(gzip.decompress(data)))
    return documents


def assert_projection(live, archive, evaluation):
    for documents in (live, archive, evaluation):
        assert PRIVATE not in json.dumps(documents)
        assert all(not span.get("links") and not span.get("traceState") for span in spans(documents))
    assert all(BODY_FIELDS.isdisjoint(attributes(span)) for span in spans(live))
    archived = {span["spanId"]: span for span in spans(archive)}
    assert {index for index, span in archived.items() if BODY_FIELDS.intersection(attributes(span))} == {span_id(5), span_id(6)}
    assert attributes(archived[span_id(5)])["lab.body.answer"] == "allowed synthetic content"
    assert all(attributes(archived[span_id(6)])[key] == "[REDACTED]" for key in BODY_FIELDS)
    unknown = archived[span_id(2)]
    assert unknown["name"] == "unknown.operation"
    assert unknown["parentSpanId"] == span_id(1)
    assert attributes(unknown)["http.route"] == "/synthetic"
    assert attributes(unknown)["gen_ai.request.model"] == "synthetic-model"
    assert unknown["events"][0]["attributes"][0]["key"] == "exception.type"
    assert {attributes(span)["langfuse.observation.output"] for span in spans(evaluation)} == {"permitted evaluation content"}


def local_store(stack, directory, rustfs, endpoints, env):
    import boto3
    from botocore.config import Config
    from botocore.exceptions import ClientError

    store = directory / "store"
    store.mkdir()
    key, secret = secrets.token_hex(10), secrets.token_hex(24)
    env.update({
        "AWS_ACCESS_KEY_ID": key, "AWS_SECRET_ACCESS_KEY": secret,
        "RUSTFS_ACCESS_KEY": key, "RUSTFS_SECRET_KEY": secret, "RUSTFS_CONSOLE_ENABLE": "false",
        "RAW_S3_ENDPOINT": f"http://{endpoints['s3']}", "RAW_S3_BUCKET": BUCKET, "RAW_FLUSH_TIMEOUT": "250ms",
    })
    s3 = boto3.client("s3", endpoint_url=env["RAW_S3_ENDPOINT"], region_name="us-east-1",
                      aws_access_key_id=key, aws_secret_access_key=secret,
                      config=Config(proxies={}, retries={"total_max_attempts": 1}, s3={"addressing_style": "path"}))

    def start_rustfs():
        process = launch(stack, directory, "rustfs", [str(rustfs), "server", "--address", endpoints["s3"], str(store)], env)
        eventually("RustFS health", lambda: request_http(endpoints["s3"], "/health/live")[0] == 200)

        def ready():
            try:
                return s3.list_buckets()
            except ClientError as exc:
                if exc.response["ResponseMetadata"]["HTTPStatusCode"] != 503:
                    raise

        eventually("RustFS S3 readiness", ready)
        return process

    return s3, start_rustfs


def run(collector, rustfs, directory):
    import duckdb

    endpoints = local_endpoints("internal", "trusted", "health", "metrics", "live", "eval", "s3")
    queue = directory / "queue"
    queue.mkdir()
    live_path = directory / "live.jsonl"
    eval_path = directory / "eval.jsonl"
    env = {
        "PATH": os.environ["PATH"], "HOME": str(directory), "TZ": "Pacific/Honolulu",
        "AWS_EC2_METADATA_DISABLED": "true",
        "OTEL_INTERNAL_ENDPOINT": endpoints["internal"], "OTEL_TRUSTED_ENDPOINT": endpoints["trusted"],
        "OTEL_HEALTH_ENDPOINT": endpoints["health"], "LIVE_OTLP_ENDPOINT": endpoints["live"], "LIVE_OTLP_INSECURE": "true",
        "OTEL_METRICS_PORT": endpoints["metrics"].rsplit(":", 1)[1],
        "EVAL_OTLP_ENDPOINT": f"http://{endpoints['eval']}", "EVAL_OTLP_AUTHORIZATION": "Basic local-test",
        "RAW_QUEUE_DIR": str(queue),
    }
    upstream = directory / "upstream.json"
    upstream.write_text(json.dumps({
        "receivers": {
            "otlp/live": {"protocols": {"grpc": {"endpoint": endpoints["live"]}}},
            "otlp/eval": {"protocols": {"http": {"endpoint": endpoints["eval"]}}},
        },
        "exporters": {"file/live": {"path": str(live_path)}, "file/eval": {"path": str(eval_path)}},
        "service": {"telemetry": {"metrics": {"level": "none"}}, "pipelines": {
            "traces/live": {"receivers": ["otlp/live"], "exporters": ["file/live"]},
            "traces/eval": {"receivers": ["otlp/eval"], "exporters": ["file/eval"]},
        }},
    }))
    base_command = [str(collector), "--config", str(HERE / "collector.yaml")]
    relay_command = [*base_command, "--config", str(HERE / "evaluation-compat.yaml")]
    for command in (base_command, relay_command):
        subprocess.run([command[0], "validate", *command[1:]], env=env, check=True)

    with ExitStack() as stack:
        s3, start_rustfs = local_store(stack, directory, rustfs, endpoints, env)

        def start_collector(name):
            process = launch(stack, directory, name, relay_command, env)
            eventually("Collector health", lambda: request_http(endpoints["health"], "/")[0] == 200)
            return process

        object_store = start_rustfs()
        s3.create_bucket(Bucket=BUCKET)
        lifecycle = json.loads((HERE / "raw-lifecycle.json").read_text())
        s3.put_bucket_lifecycle_configuration(Bucket=BUCKET, LifecycleConfiguration=lifecycle)
        assert s3.get_bucket_lifecycle_configuration(Bucket=BUCKET)["Rules"] == lifecycle["Rules"]
        launch(stack, directory, "upstream", [str(collector), "--config", str(upstream)], env)
        relay = start_collector("collector-first")
        channel = stack.enter_context(grpc.insecure_channel(endpoints["internal"]))
        stub = TraceServiceStub(channel)

        def post(index, *, trusted=False, phase=1, extra_attributes=None, **fields):
            document = fixture(index, phase=phase, **fields)
            if extra_attributes:
                attr(document.resource_spans[0].scope_spans[0].spans[0], extra_attributes)
            send(stub, endpoints["trusted"], document, trusted=trusted)

        eval_fields = {"service": "lab-demo", "evaluation": "opt-in", "body": "permitted evaluation content"}
        post(1, permission=True)
        post(2, trusted=True, parent=1)
        post(3, trusted=True, permission=False)
        post(4, trusted=True, permission="true")
        post(5, trusted=True, permission=True, body="allowed synthetic content")
        post(6, trusted=True, permission=True, body=f'prefix\n{{\\"password\\":\\"{PRIVATE}\\"}}')
        post(7, trusted=True, **eval_fields)
        post(8, permission=True, **eval_fields)
        post(9, trusted=True, status=500, permission=True, extra_attributes={"lab.role": "child"}, **eval_fields)
        initial = {span_id(index) for index in range(1, 10)}
        eventually("initial live IDs", lambda: initial <= ids(read_json_lines(live_path)))
        eventually("initial archive IDs", lambda: initial <= ids(read_archive(s3, directory)))

        object_store.terminate()
        object_store.wait(10)
        post(10, phase=2, permission=True)
        eventually("Raw exporter retry", lambda: "Will retry the request" in (directory / "collector-first.log").read_text())
        post(11, phase=2, trusted=True, parent=10, **eval_fields)
        replay = {span_id(10), span_id(11)}
        expected = initial | replay
        expected_eval = {span_id(7), span_id(11)}
        eventually("all live IDs while RustFS is stopped", lambda: expected <= ids(read_json_lines(live_path)))
        eventually("eligible eval IDs while RustFS is stopped", lambda: expected_eval <= ids(read_json_lines(eval_path)))
        relay.kill()
        relay.wait(5)
        start_rustfs()
        assert ids(read_archive(s3, directory)) == initial
        start_collector("collector-restarted")
        eventually("every queued span to replay", lambda: expected <= ids(read_archive(s3, directory)))

        live, archive, evaluation = read_json_lines(live_path), read_archive(s3, directory), read_json_lines(eval_path)
        assert ids(live) == ids(archive) == expected
        trace_pairs = {((1 if index <= 9 else 2).to_bytes(16, "big").hex(), span_id(index)) for index in range(1, 12)}
        for documents in (live, archive):
            assert {(span["traceId"], span["spanId"]) for span in spans(documents)} == trace_pairs
        assert Counter(span["spanId"] for span in spans(evaluation)) == Counter(expected_eval)
        assert_projection(live, archive, evaluation)
        shutil.copyfile(next(directory.glob("*.json.gz")), directory / "duplicate.json.gz")
        rows = duckdb.connect().execute((HERE / "spans.sql").read_text(), [str(directory / "*.json.gz")]).fetchall()
        assert {row[:2] for row in rows} == trace_pairs and len(rows) == len(trace_pairs)
        assert any(row[1:5] == (span_id(2), span_id(1), "unregistered-service", "unknown.operation") for row in rows)
        assert any(row[1:3] == (span_id(11), span_id(10)) for row in rows)
        duplicates = len(spans(archive)) - len(ids(archive))
        print(f"PASS input/live/raw={len(expected)}/{len(ids(live))}/{len(ids(archive))}, "
              f"replayed={len(replay)}, missing=0, raw_duplicates={duplicates}, eval={len(expected_eval)}")
        print(f"Trace span IDs: {sorted(expected)}. Restored after restart: {sorted(replay)}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bin-dir", required=True, type=Path, help="Directory with otelcol-contrib and rustfs")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="agent-platform-telemetry-") as tmp:
        directory = Path(tmp)
        try:
            run((args.bin_dir / "otelcol-contrib").resolve(), (args.bin_dir / "rustfs").resolve(), directory)
        except Exception:
            for logfile in sorted(directory.glob("*.log")):
                print(f"{logfile.name}\n{logfile.read_text()[-5000:]}")
            raise
