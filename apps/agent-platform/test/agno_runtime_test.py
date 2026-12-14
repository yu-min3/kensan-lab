"""Exercise AgentOS against a synthetic Responses API without making model calls."""

import asyncio
import hashlib
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import httpx

RUNTIME = Path(__file__).resolve().parents[1] / "runtime" / "agno"
sys.path.insert(0, str(RUNTIME))
SESSION_MARKER = "training-session-marker"
TRACE_ID = "12345678901234567890123456789012"


class SyntheticResponses(BaseHTTPRequestHandler):
    def do_POST(self):
        content = self.rfile.read(int(self.headers["content-length"]))
        payload = json.loads(content)
        if self.path == "/v1/traces":
            self.server.spans.extend(
                span
                for resource in payload["resourceSpans"]
                for scope in resource["scopeSpans"]
                for span in scope["spans"]
            )
            self.send_response(200)
            self.end_headers()
            return
        self.server.requests.append((self.path, self.headers, payload))
        answer = (
            SESSION_MARKER
            if SESSION_MARKER in json.dumps(payload["input"])
            else "No saved marker"
        )
        response = {
            "id": f"resp_fixture_{len(self.server.requests)}",
            "object": "response",
            "status": "completed",
            "model": "fixture-model",
            "output": [],
            "usage": None,
        }
        if not payload.get("stream"):
            response["output"] = [
                {
                    "type": "message",
                    "id": "fixture-message",
                    "role": "assistant",
                    "content": [
                        {"type": "output_text", "text": answer, "annotations": []}
                    ],
                }
            ]
            body = json.dumps(response).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        messages = [
            {"type": "response.created", "response": response},
            {
                "type": "response.output_text.delta",
                "item_id": "fixture-message",
                "output_index": 0,
                "content_index": 0,
                "delta": answer,
            },
            {"type": "response.completed", "response": response},
        ]
        body = "".join(
            f"data: {json.dumps(dict(message, sequence_number=index))}\n\n"
            for index, message in enumerate(messages)
        ).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


class AgnoRuntimeTest(unittest.TestCase):
    def test_stream_and_sqlite_session_scope(self):
        gateway = ThreadingHTTPServer(("127.0.0.1", 0), SyntheticResponses)
        gateway.requests = []
        gateway.spans = []
        thread = threading.Thread(target=gateway.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(gateway.server_close)
        self.addCleanup(gateway.shutdown)
        with tempfile.TemporaryDirectory() as directory:
            token = Path(directory) / "workload-token"
            token.write_text("synthetic-test-token")
            key = Path(directory) / "turn-key"
            key.write_bytes(b"x" * 32)
            bundle = Path(directory) / "release.json"
            bundle.write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "agent": "general",
                        "prompts": {
                            "answer": {
                                "name": "fixture/general",
                                "type": "text",
                                "version": 2,
                                "prompt": "Use synthetic responses",
                                "config": {},
                            }
                        },
                    }
                )
            )
            release = hashlib.sha256(bundle.read_bytes()).hexdigest()
            settings = {
                "APP_OTLP_HTTP": f"http://127.0.0.1:{gateway.server_port}/v1/traces",
                "TURN_DELEGATION_KEY_FILE": str(key),
                "TURN_ARCHIVE_ALLOWED": "true",
                "TURN_EVALUATION_ALLOWED": "true",
                "AGENT_RELEASE_FILE": str(bundle),
                "AGENT_RELEASE_SHA256": release,
                "WORKLOAD_TOKEN_FILE": str(token),
                "AGNO_DB_PATH": str(Path(directory) / "sessions.sqlite"),
                "AGNO_NOTES_FILE": str(
                    Path(__file__).with_name("fixtures") / "notes.json"
                ),
                "LAB_CAPTURE": "false",
                "MODEL_GATEWAY_URL": f"http://127.0.0.1:{gateway.server_port}/v1",
                "OTEL_EXPORTER_OTLP_ENDPOINT": "",
                "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": "",
            }
            with patch.dict(os.environ, settings):
                from server import app
                from server import client as model_client
                from turn.asgi import delegated_headers

                async def exercise():
                    try:
                        async with httpx.AsyncClient(
                            transport=httpx.ASGITransport(app=app),
                            base_url="http://127.0.0.1",
                        ) as http:
                            self.assertEqual(
                                (await http.get("/health")).status_code, 200
                            )

                            async def send(
                                message, session, user, *, headers=None, stream=True
                            ):
                                response = await http.post(
                                    "/agents/general/runs",
                                    data={
                                        "message": message,
                                        "session_id": session,
                                        "user_id": user,
                                        "stream": str(stream).lower(),
                                    },
                                    headers={
                                        "traceparent": f"00-{TRACE_ID}-1234567890123456-01",
                                        **(headers or {}),
                                    },
                                )
                                self.assertEqual(response.status_code, 200)
                                self.assertEqual(
                                    response.headers["x-agent-release"], release
                                )
                                if not stream:
                                    return response.json()["content"]
                                self.assertIn(
                                    "text/event-stream",
                                    response.headers["content-type"],
                                )
                                events = [
                                    json.loads(line[5:])
                                    for line in response.text.splitlines()
                                    if line.startswith("data:")
                                ]
                                self.assertIn(
                                    "RunCompleted", [event["event"] for event in events]
                                )
                                return "".join(
                                    event.get("content", "")
                                    for event in events
                                    if event["event"] == "RunContent"
                                )

                            self.assertEqual(
                                await send(
                                    f"Remember {SESSION_MARKER}", "session-a", "user-a"
                                ),
                                SESSION_MARKER,
                            )
                            token.write_text("rotated-synthetic-test-token")
                            self.assertEqual(
                                await send("Repeat the marker", "session-a", "user-a"),
                                SESSION_MARKER,
                            )
                            self.assertEqual(
                                await send("Repeat the marker", "session-b", "user-a"),
                                "No saved marker",
                            )
                            route = "/agents/general/runs"
                            child = delegated_headers(
                                key.read_bytes(),
                                path=route,
                                traceparent=f"00-{TRACE_ID}-{'4' * 16}-01",
                                turn_id="5" * 32,
                                role="child",
                                purpose="online",
                                evaluation_allowed=True,
                                archive_allowed=True,
                            )
                            # Gateway adds its own span without changing the W3C trace.
                            child["traceparent"] = f"00-{TRACE_ID}-{'6' * 16}-01"
                            self.assertEqual(
                                await send(
                                    "Synthetic child",
                                    "session-c",
                                    "user-c",
                                    headers=child,
                                ),
                                "No saved marker",
                            )
                            self.assertEqual(
                                await send(
                                    "Synthetic JSON",
                                    "session-d",
                                    "user-d",
                                    stream=False,
                                ),
                                "No saved marker",
                            )
                            denied = await http.post(
                                route,
                                data={"message": "Denied", "stream": "true"},
                                headers={"X-Turn-Delegation": "untrusted"},
                            )
                            self.assertEqual(denied.status_code, 403)
                    finally:
                        await model_client.close()

                asyncio.run(exercise())
            self.assertTrue(Path(settings["AGNO_DB_PATH"]).is_file())

        self.assertEqual(len(gateway.requests), 5)
        self.assertEqual(len(gateway.spans), 5)
        for span in gateway.spans[:3] + gateway.spans[4:]:
            attrs = {item["key"]: item["value"] for item in span["attributes"]}
            self.assertEqual(span["name"], "agent.turn")
            self.assertEqual(attrs["lab.outcome"], {"stringValue": "success"})
            self.assertEqual(attrs["lab.agent.release"], {"stringValue": release})
            self.assertEqual(attrs["lab.evaluation_allowed"], {"boolValue": False})
            self.assertFalse(
                any(key.startswith(("lab.body.", "lab.eval.")) for key in attrs)
            )
        child_span = gateway.spans[3]
        child_attrs = {item["key"]: item["value"] for item in child_span["attributes"]}
        self.assertEqual(child_span["name"], "agent.run")
        self.assertEqual(child_span["parentSpanId"], "6" * 16)
        self.assertEqual(child_attrs["lab.turn.id"], {"stringValue": "5" * 32})
        self.assertEqual(child_attrs["lab.evaluation_allowed"], {"boolValue": True})
        self.assertEqual(child_attrs["lab.body_allowed"], {"boolValue": False})
        self.assertFalse(
            any(key.startswith(("lab.body.", "lab.eval.")) for key in child_attrs)
        )
        for path, headers, payload in gateway.requests:
            self.assertEqual(path, "/v1/responses")
            self.assertIn(TRACE_ID, headers["traceparent"])
            self.assertEqual(payload["model"], "lab-small")
            self.assertIn("Use synthetic responses", json.dumps(payload))
            self.assertEqual(payload["store"], False)
        self.assertEqual(
            gateway.requests[0][1]["authorization"], "Bearer synthetic-test-token"
        )
        self.assertEqual(
            gateway.requests[1][1]["authorization"],
            "Bearer rotated-synthetic-test-token",
        )
        self.assertIn(SESSION_MARKER, json.dumps(gateway.requests[1][2]["input"]))
        self.assertNotIn(SESSION_MARKER, json.dumps(gateway.requests[2][2]["input"]))


if __name__ == "__main__":
    unittest.main()
