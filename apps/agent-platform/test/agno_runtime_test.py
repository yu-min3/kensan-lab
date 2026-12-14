"""Exercise AgentOS against a synthetic Responses API without making model calls."""

import asyncio
import json
import os
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx

RUNTIME = Path(__file__).resolve().parents[1] / "runtime" / "agno"
sys.path.insert(0, str(RUNTIME))
SESSION_MARKER = "training-session-marker"
TRACE_ID = "12345678901234567890123456789012"


class SyntheticResponses(BaseHTTPRequestHandler):
    def do_POST(self):
        content = self.rfile.read(int(self.headers["content-length"]))
        payload = json.loads(content)
        self.server.requests.append((self.path, self.headers, payload))
        answer = SESSION_MARKER if SESSION_MARKER in json.dumps(payload["input"]) else "No saved marker"
        response = {
            "id": f"resp_fixture_{len(self.server.requests)}",
            "object": "response",
            "status": "completed",
            "model": "fixture-model",
            "output": [],
            "usage": None,
        }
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
        thread = threading.Thread(target=gateway.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(gateway.server_close)
        self.addCleanup(gateway.shutdown)
        with tempfile.TemporaryDirectory() as directory:
            token = Path(directory) / "workload-token"
            token.write_text("synthetic-test-token")
            settings = {
                "WORKLOAD_TOKEN_FILE": str(token),
                "AGNO_DB_PATH": str(Path(directory) / "sessions.sqlite"),
                "AGNO_NOTES_FILE": str(Path(__file__).with_name("fixtures") / "notes.json"),
                "LAB_CAPTURE": "false",
                "MODEL_GATEWAY_URL": f"http://127.0.0.1:{gateway.server_port}/v1",
                "OTEL_EXPORTER_OTLP_ENDPOINT": "",
                "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": "",
            }
            with patch.dict(os.environ, settings):
                from server import app, client as model_client

                async def exercise():
                    try:
                        async with httpx.AsyncClient(
                            transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1"
                        ) as http:
                            self.assertEqual((await http.get("/health")).status_code, 200)

                            async def send(message, session, user):
                                response = await http.post(
                                    "/agents/general/runs",
                                    data={
                                        "message": message, "session_id": session,
                                        "user_id": user, "stream": "true",
                                    },
                                    headers={"traceparent": f"00-{TRACE_ID}-1234567890123456-01"},
                                )
                                self.assertEqual(response.status_code, 200)
                                self.assertIn("text/event-stream", response.headers["content-type"])
                                events = [
                                    json.loads(line[5:]) for line in response.text.splitlines()
                                    if line.startswith("data:")
                                ]
                                self.assertIn("RunCompleted", [event["event"] for event in events])
                                return "".join(
                                    event.get("content", "") for event in events
                                    if event["event"] == "RunContent"
                                )

                            self.assertEqual(
                                await send(f"Remember {SESSION_MARKER}", "session-a", "user-a"),
                                SESSION_MARKER,
                            )
                            token.write_text("rotated-synthetic-test-token")
                            self.assertEqual(
                                await send("Repeat the marker", "session-a", "user-a"), SESSION_MARKER
                            )
                            self.assertEqual(
                                await send("Repeat the marker", "session-b", "user-a"), "No saved marker"
                            )
                    finally:
                        await model_client.close()

                asyncio.run(exercise())
            self.assertTrue(Path(settings["AGNO_DB_PATH"]).is_file())

        self.assertEqual(len(gateway.requests), 3)
        for path, headers, payload in gateway.requests:
            self.assertEqual(path, "/v1/responses")
            self.assertIn(TRACE_ID, headers["traceparent"])
            self.assertEqual(payload["model"], "lab-small")
            self.assertEqual(payload["stream"], True)
            self.assertEqual(payload["store"], False)
        self.assertEqual(gateway.requests[0][1]["authorization"], "Bearer synthetic-test-token")
        self.assertEqual(gateway.requests[1][1]["authorization"], "Bearer rotated-synthetic-test-token")
        self.assertIn(SESSION_MARKER, json.dumps(gateway.requests[1][2]["input"]))
        self.assertNotIn(SESSION_MARKER, json.dumps(gateway.requests[2][2]["input"]))


if __name__ == "__main__":
    unittest.main()
