import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event
import time
import unittest

import yaml

from compile_gateway import compile_gateway, GatewaySettings


HERE = Path(__file__).resolve().parent
REGISTRY = HERE.parent / "registry"
ISSUER = "https://issuer.example"
AUDIENCE = "fixture-gateway"
AGENT = "/agents/research/runs"
CHAT = "/v1/chat/completions"
RESPONSES = "/v1/responses"
REPORTER = "system:serviceaccount:fixture-clients:reports"
DEMO = "system:serviceaccount:fixture-clients:demo"
RUNTIME = "system:serviceaccount:fixture-agents:research"


def run(*command, data=None):
    result = subprocess.run(command, input=data, capture_output=True, timeout=15)
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors="replace"))
    return result.stdout


def base64url(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def token(private_key, subject, **claims):
    header = base64url(json.dumps({"alg": "RS256", "kid": "fixture"}).encode())
    payload = base64url(json.dumps({
        "iss": ISSUER, "aud": AUDIENCE, "sub": subject, "exp": int(time.time()) + 120, **claims,
    }).encode())
    content = f"{header}.{payload}"
    signature = run("openssl", "dgst", "-sha256", "-sign", private_key, data=content.encode())
    return f"{content}.{base64url(signature)}"


def signing_key(root):
    private_key = root / "jwt.pem"
    run("openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048",
        "-out", private_key)
    modulus = run("openssl", "rsa", "-in", private_key, "-noout", "-modulus")
    jwks = root / "jwks.json"
    jwks.write_text(json.dumps({"keys": [{
        "kty": "RSA", "alg": "RS256", "use": "sig", "kid": "fixture",
        "n": base64url(bytes.fromhex(modulus.decode().split("=")[1].strip())),
        "e": "AQAB",
    }]}), encoding="utf-8")
    return private_key, jwks


def compiled_registry(root):
    document = yaml.safe_load((REGISTRY / "example.yaml").read_text(encoding="utf-8"))
    first = document["agents"][0]
    document["agents"].append({
        **first, "agent": "closed", "service": "closed:8000", "serviceAccount": "closed",
        "route": "POST /agents/closed/runs", "allowCallers": [], "allowModels": [], "tools": [],
    })
    primary = document["models"][0]
    document["models"].extend([
        {**primary, "model": "lab-large", "upstreamModel": "fixture-large", "apiPaths": [CHAT]},
        {**primary, "model": "lab-restricted", "upstreamModel": "fixture-restricted",
         "apiPaths": [RESPONSES]},
    ])
    document["callers"][1]["allowModels"].append("lab-large")
    path = root / "registry.yaml"
    path.write_text(yaml.safe_dump(document), encoding="utf-8")
    return json.loads(run(sys.executable, REGISTRY / "compile_registry.py", path))


def free_ports():
    with socket.socket() as first, socket.socket() as second:
        first.bind(("127.0.0.1", 0))
        second.bind(("127.0.0.1", 0))
        return first.getsockname()[1], second.getsockname()[1]


@contextmanager
def stub_upstream(requests, trace_received):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def record(self):
            length = int(self.headers.get("Content-Length", "0"))
            data = self.rfile.read(length)
            if self.path == "/v1/traces":
                self.send_response(200)
                self.send_header("Content-Type", "application/x-protobuf")
                self.send_header("Content-Length", "0")
                self.end_headers()
                if self.command == "POST" and data and self.headers.get("Content-Type") == "application/x-protobuf":
                    trace_received.set()
                return
            body = json.loads(data or "{}")
            requests.append((self.command, self.path, body.get("model"), [
                self.headers.get("Authorization"), self.headers.get("Proxy-Authorization"),
                self.headers.get("X-API-Key"), self.headers.get("Cookie"),
                self.headers.get("X-Turn-Delegation"),
            ]))
            if self.path == RESPONSES:
                fixture = {
                    "id": "fixture", "object": "response", "created_at": 1,
                    "status": "completed", "model": body["model"], "output": [],
                }
            elif self.path == CHAT:
                fixture = {"id": "fixture", "object": "chat.completion", "choices": []}
            else:
                fixture = {"received": True}
            data = json.dumps(fixture).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_POST = record
        do_GET = record

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, ThreadPoolExecutor(1) as pool:
        worker = pool.submit(server.serve_forever, poll_interval=0.05)
        try:
            yield f"127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            worker.result(timeout=5)


def wait_for_listener(process, port):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline and process.poll() is None:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                return
        except OSError:
            time.sleep(0.05)
    raise RuntimeError(f"agentgateway did not listen on port {port}")


@contextmanager
def gateway_process(binary, root, config, settings):
    path = root / "gateway.json"
    config.setdefault("config", {}).update(
        {"adminAddr": "off", "statsAddr": "off", "readinessAddr": "off"}
    )
    path.write_text(json.dumps(config), encoding="utf-8")
    run(binary, "--file", path, "--validate-only")
    log_path = root / "gateway.log"
    with log_path.open("w+", encoding="utf-8") as log:
        process = subprocess.Popen([binary, "--file", path], stdout=log, stderr=log)
        try:
            wait_for_listener(process, settings.jwt_port)
            wait_for_listener(process, settings.judge_port)
            yield
        except RuntimeError as error:
            log.seek(0)
            raise RuntimeError(log.read()) from error
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=3)


def request(port, method, path, credential, model):
    headers = {"Content-Type": "application/json"}
    if credential:
        headers.update({
            "Authorization": f"Bearer {credential}",
            "Proxy-Authorization": f"Bearer {credential}",
            "X-API-Key": credential,
            "Cookie": f"fixture-session={credential}",
            "X-Turn-Delegation": "fixture-claim",
        })
    body = {"messages": [{"role": "user", "content": "fixture"}]} if path == CHAT else {"input": "fixture"}
    if model is not None:
        body["model"] = model
    conn = HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request(method, path, json.dumps(body), headers)
        response = conn.getresponse()
        response.read()
        return response.status
    finally:
        conn.close()


class GatewayTests(unittest.TestCase):
    def test_cli_renders_stable_config_without_raw_credentials(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            key_hash_path = root / "judge.sha256"
            key_hash = "sha256:" + hashlib.sha256(secrets.token_bytes(32)).hexdigest()
            key_hash_path.write_text(key_hash, encoding="utf-8")
            values_path = root / "values.json"
            values_path.write_text(json.dumps(compiled_registry(root)), encoding="utf-8")
            command = [
                sys.executable, HERE / "compile_gateway.py", values_path, "--issuer", ISSUER,
                "--audience", AUDIENCE, "--jwks-file", root / "jwks.json",
                "--credential-root", root, "--judge-model", "lab-small",
                "--judge-key-hash-file", key_hash_path,
            ]
            config_bytes = run(*command)
            self.assertEqual(config_bytes, run(*command))
            config = json.loads(config_bytes)
            self.assertNotIn("config", config)
            with_otlp = json.loads(run(*command, "--otlp-endpoint", "http://collector.example:4317"))
            self.assertEqual(with_otlp["config"]["tracing"], {
                "otlpEndpoint": "http://collector.example:4317",
                "otlpProtocol": "grpc",
                "randomSampling": True,
            })
            self.assertEqual(config["gateways"]["workload-jwt"]["port"], 8080)
            self.assertEqual(config["gateways"]["scoring-key"]["port"], 8082)
            self.assertEqual(
                config["gateways"]["scoring-key"]["apiKey"]["keys"],
                [{
                    "keyHash": key_hash, "allowedModels": ["lab-small"],
                    "metadata": {"platformAccess": "judge"},
                }],
            )
            self.assertEqual(
                config["routes"][1]["backends"],
                [{"host": "research.fixture-agents.svc.cluster.local:8000"}],
            )
            self.assertEqual(
                config["llm"]["models"][0]["params"]["apiKey"],
                {"file": str(root / "fixture-provider" / "api-key")},
            )
            key_hash_path.write_text("fixture-raw-key", encoding="utf-8")
            rejected = subprocess.run(command, capture_output=True, timeout=10)
            self.assertEqual(rejected.returncode, 1)
            self.assertEqual(rejected.stdout, b"")
            self.assertIn(b"scoring key digest is invalid", rejected.stderr)

    def test_live_policies(self):
        binary = os.environ.get("AGENTGATEWAY_BIN")
        if not binary:
            self.skipTest("Set AGENTGATEWAY_BIN to the agentgateway v1.8.1 binary")
        self.assertEqual(run(binary, "-V").decode().strip(), "1.8.1")
        upstream_requests = []
        trace_received = Event()
        with TemporaryDirectory() as directory, stub_upstream(upstream_requests, trace_received) as backend:
            root = Path(directory)
            private_key, jwks = signing_key(root)
            provider_key = secrets.token_urlsafe(32)
            judge_key = secrets.token_urlsafe(32)
            secret_dir = root / "fixture-provider"
            secret_dir.mkdir()
            (secret_dir / "api-key").write_text(provider_key, encoding="utf-8")
            jwt_port, judge_port = free_ports()
            judge_hash = "sha256:" + hashlib.sha256(judge_key.encode()).hexdigest()
            settings = GatewaySettings(
                ISSUER, AUDIENCE, jwks, root, "lab-small", judge_hash, "127.0.0.1",
                jwt_port, judge_port, f"http://{backend}/v1",
                otlp_endpoint=f"http://{backend}", otlp_protocol="http",
            )
            values = compiled_registry(root)
            config = compile_gateway(values, settings, resolve_backend=lambda _: backend)
            report = token(private_key, REPORTER)
            demo = token(private_key, DEMO)
            runtime = token(private_key, RUNTIME)
            unknown = token(private_key, "system:serviceaccount:fixture-other:reports")
            other_aud = token(private_key, REPORTER, aud="other-audience")
            other_issuer = token(private_key, REPORTER, iss="https://other-issuer.example")
            expired = token(private_key, REPORTER, exp=int(time.time()) - 300)
            cases = [
                ("report calls Agent", jwt_port, "POST", AGENT, report, None, 200, None),
                ("runtime calls Responses", jwt_port, "POST", RESPONSES, runtime, "lab-small", 200, "fixture-small"),
                ("demo calls Chat", jwt_port, "POST", CHAT, demo, "lab-large", 200, "fixture-large"),
                ("judge calls scoring model", judge_port, "POST", CHAT, judge_key, "lab-small", 200, "fixture-small"),
                ("model caller lacks Agent", jwt_port, "POST", AGENT, demo, None, 403, None),
                ("unregistered namespace", jwt_port, "POST", AGENT, unknown, None, 403, None),
                ("different audience", jwt_port, "POST", AGENT, other_aud, "lab-small", 401, None),
                ("different issuer", jwt_port, "POST", AGENT, other_issuer, "lab-small", 401, None),
                ("expired JWT", jwt_port, "POST", AGENT, expired, "lab-small", 401, None),
                ("missing JWT", jwt_port, "POST", AGENT, None, "lab-small", 401, None),
                ("wrong method", jwt_port, "GET", AGENT, report, "lab-small", 403, None),
                ("wrong exact path", jwt_port, "POST", AGENT + "/extra", report, "lab-small", 403, None),
                ("empty Agent grants", jwt_port, "POST", "/agents/closed/runs", report, "lab-small", 403, None),
                ("caller lacks model", jwt_port, "POST", RESPONSES, report, "lab-small", 403, None),
                ("runtime lacks Chat model", jwt_port, "POST", CHAT, runtime, "lab-large", 403, None),
                ("model on unregistered API", jwt_port, "POST", RESPONSES, demo, "lab-large", 403, None),
                ("empty model grants", jwt_port, "POST", RESPONSES, demo, "lab-restricted", 403, None),
                ("explicit model required", jwt_port, "POST", RESPONSES, demo, None, 400, None),
                ("unregistered model", jwt_port, "POST", RESPONSES, demo, "lab-unknown", 404, None),
                ("scoring key calls Agent", judge_port, "POST", AGENT, judge_key, "lab-small", 403, None),
                ("scoring key calls Responses", judge_port, "POST", RESPONSES, judge_key, "lab-small", 403, None),
                ("scoring key calls other model", judge_port, "POST", CHAT, judge_key, "lab-large", 403, None),
                ("wrong scoring key", judge_port, "POST", CHAT, "fixture-invalid", "lab-small", 401, None),
                ("JWT on scoring listener", judge_port, "POST", CHAT, demo, "lab-small", 401, None),
                ("scoring key on JWT listener", jwt_port, "POST", RESPONSES, judge_key, "lab-small", 401, None),
            ]
            with gateway_process(binary, root, config, settings):
                for label, port, method, path, credential, model, expected_status, forwarded_model in cases:
                    with self.subTest(label=label):
                        before = len(upstream_requests)
                        status = request(port, method, path, credential, model)
                        seen = upstream_requests[before:]
                        self.assertEqual(len(seen), int(expected_status == 200), f"status={status}")
                        self.assertEqual(status, expected_status)
                        if expected_status == 200:
                            prefix = None if path == AGENT else f"Bearer {provider_key}"
                            upstream_method, upstream_path, model_id, upstream_credentials = seen[0]
                            self.assertEqual((upstream_method, upstream_path), (method, path))
                            self.assertEqual(model_id, forwarded_model)
                            claim = "fixture-claim" if path == AGENT else None
                            self.assertTrue(upstream_credentials == [prefix, None, None, None, claim])
                self.assertTrue(trace_received.wait(timeout=12), "no OTLP HTTP trace reached the stub")


if __name__ == "__main__":
    unittest.main()
