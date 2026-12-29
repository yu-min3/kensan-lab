"""Run the deployed web bundle against inert adapters. No network outside loopback."""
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

ROOT = Path(__file__).resolve().parents[1] / "kubernetes/llmops/gateway"
WEB = yaml.safe_load((ROOT / "playground-web.yaml").read_text())
POD = next(yaml.safe_load_all((ROOT / "demo.yaml").read_text()))["spec"]["template"]["spec"]
HOST = "ai-playground.platform.yu-min3.com"


class Playground(unittest.TestCase):
    def test_bundle(self):
        sources = POD["volumes"][0]["projected"]["sources"]
        self.assertEqual(sources[0]["configMap"]["name"], WEB["metadata"]["name"])
        data = WEB["data"]
        self.assertEqual(set(data), {"demo.mjs", "index.html", "prompt.mjs"})
        self.assertTrue(set(data).isdisjoint(i["path"] for i in sources[1]["configMap"]["items"]))
        # Same file order and NUL framing as the lab release generator.
        digest = hashlib.sha256()
        for name in ("demo.mjs", "prompt.mjs"):
            digest.update(name.encode() + b"\0" + hashlib.sha256(data[name].encode()).digest())
        env = {x["name"]: x["value"] for x in POD["containers"][0]["env"]}
        model = json.loads(env["LAB_VERSIONS"])["model"]
        self.assertEqual(model["harness.version"], digest.hexdigest())
        release = model.pop("release")
        self.assertEqual(release, hashlib.sha256(json.dumps(model, sort_keys=True).encode()).hexdigest())

    def test_origin(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, body in WEB["data"].items():
                (Path(folder) / name).write_text(body)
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

                    for _ in range(100):
                        try:
                            if request("GET", "/health", HOST)[0] == 200:
                                break
                        except ConnectionRefusedError:
                            time.sleep(0.02)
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
