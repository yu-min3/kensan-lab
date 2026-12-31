"""Run the Playground image sources against inert adapters. No network outside loopback."""
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "apps/ai"
VALUES = yaml.safe_load((APP / "deploy/values.yaml").read_text())
PLATFORM = yaml.safe_load((ROOT / "charts/web-app/files/platform.yaml").read_text())
LABEL, = VALUES["expose"]["hosts"]
HOST = f"{LABEL}.{PLATFORM['domain']}"


class Playground(unittest.TestCase):
    def test_bundle(self):
        env = VALUES["env"]
        versions = json.loads(env["LAB_VERSIONS"])
        bundles = {
            "model": (APP, ["demo.mjs", "prompt.mjs"]),
            "app": (APP, ["app-agent.mjs"]),
            "general": (ROOT / "apps/agno", ["requirements.txt", "server.py"]),
            "sdk": (ROOT / "apps/codex", ["package-lock.json", "package.json", "prompt.mjs", "worker.mjs"]),
            "codex": (ROOT / "apps/codex", ["package-lock.json", "package.json", "worker.mjs"]),
        }
        for route, (folder, names) in bundles.items():
            digest = hashlib.sha256()
            for name in names:
                digest.update(name.encode() + b"\0" + hashlib.sha256((folder / name).read_bytes()).digest())
            self.assertEqual(versions[route]["harness.version"], digest.hexdigest())
        notes = hashlib.sha256((APP / "samples/notes.json").read_bytes()).hexdigest()
        for route in ("app", "general", "sdk"):
            self.assertEqual(versions[route]["notes.version"], notes)
        for item in versions.values():
            release = item.pop("release")
            self.assertEqual(release, hashlib.sha256(json.dumps(item, sort_keys=True).encode()).hexdigest())

    def test_trace_destination(self):
        # Exercise both exporters with fake fetch. No model, collector or credentials.
        with tempfile.TemporaryDirectory() as folder:
            notes = Path(folder) / "notes.json"
            notes.write_text("[]")
            env = {
                "PATH": os.environ["PATH"],
                "APP_NOTES_FILE": str(notes),
                "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": "http://collector.invalid/v1/traces",
            }
            subprocess.run(["node", "--input-type=module", "-e", """
                import assert from "node:assert/strict";
                import {appRun} from "./app-agent.mjs";
                import {beginTurn} from "./evaluation.mjs";
                const sent = [];
                globalThis.fetch = async (url, request) => {
                    if (url === "http://model.invalid/v1/responses") {
                        return Response.json({output:[{content:[{type:"output_text", text:"ok"}]}]});
                    }
                    const resource = JSON.parse(request.body).resourceSpans[0];
                    sent.push([url, resource.scopeSpans[0].spans[0].name]);
                    return new Response();
                };
                const traceId = "a".repeat(32);
                const turn = beginTurn(traceId, null, "app", "hello");
                const result = await appRun({traceId, session:"test", input:"hello",
                    origin:"http://model.invalid", parentId:turn.id});
                assert.equal(result.status, 200);
                turn.end(200, result.output);
                const endpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
                assert.deepEqual(sent, [[endpoint, "AppAgent.run"], [endpoint, "demo.turn"]]);
            """], cwd=APP, env=env, check=True)

    def test_origin(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in ("demo.mjs", "index.html", "prompt.mjs"):
                (Path(folder) / name).write_bytes((APP / name).read_bytes())
            (Path(folder) / "app-agent.mjs").write_text("export function appRun(){throw Error()}")
            (Path(folder) / "evaluation.mjs").write_text(
                "export const feedback=()=>false, beginTurn=()=>{}, observeStream=()=>{};"
            )
            (Path(folder) / "architecture.html").write_text("http://127.0.0.1:13000/project/gatewaylab/scores")
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            env = {"PATH": os.environ["PATH"], "DEMO_HOST": "127.0.0.1", "DEMO_PORT": str(port)}
            with subprocess.Popen(["node", "demo.mjs"], cwd=folder, env=env) as proc:
                try:
                    def request(method, path, host, origin=None):
                        headers = {"Host": host}
                        if origin is not None:
                            headers["Origin"] = origin
                        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
                        try:
                            conn.request(method, path, body="{" if method == "POST" else None, headers=headers)
                            result = conn.getresponse()
                            return result.status, result.read().decode()
                        finally:
                            conn.close()

                    deadline = time.monotonic() + 15
                    while time.monotonic() < deadline:
                        if proc.poll() is not None:
                            self.fail(f"Playground exited during startup ({proc.returncode})")
                        try:
                            if request("GET", "/health", HOST)[0] == 200:
                                break
                        except ConnectionRefusedError:
                            pass
                        time.sleep(0.05)
                    else:
                        self.fail(f"Playground did not become healthy on port {port} within 15s")
                    for page in ("/", "/architecture"):
                        status, html = request("GET", page, HOST)
                        self.assertEqual(status, 200)
                        self.assertIn("https://langfuse.platform.yu-min3.com/project/gatewaylab/scores", html)
                        self.assertNotIn("127.0.0.1:13000", html)
                    # Malformed payloads must stop at parsing (400), never trigger inference.
                    for path in ("/demo/model", "/demo/feedback"):
                        for host, origin, expected in [
                            (HOST, "https://" + HOST, 400),
                            (HOST, None, 403),
                            (HOST, "null", 403),
                            (HOST, "http://" + HOST, 403),
                            (HOST, "https://" + HOST + ".example.org", 403),
                            ("other.example.org", "https://" + HOST, 403),
                            ("localhost:18080", "http://localhost:18080", 400),
                            ("localhost:18080", "http://localhost:8080", 403),
                            ("127.0.0.1:18080", None, 400),
                        ]:
                            with self.subTest(path=path, host=host, origin=origin):
                                self.assertEqual(request("POST", path, host, origin)[0], expected)
                finally:
                    proc.terminate()


if __name__ == "__main__":
    unittest.main()
