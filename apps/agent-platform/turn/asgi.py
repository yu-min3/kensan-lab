"""Apply the Agent turn contract at an AgentOS HTTP response boundary."""

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from pathlib import Path

import httpx
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse

TRACEPARENT = re.compile(r"00-([a-f0-9]{32})-([a-f0-9]{16})-([a-f0-9]{2})")
TURN_ID = re.compile(r"[a-f0-9]{32}")
RETRY_KEY = re.compile(r"[a-zA-Z0-9_-]{16,128}")
CREDENTIAL = re.compile(
    r"bearer\s+|\bsk-[\w-]{10,}|\beyJ[\w-]+\.[\w-]+\.|"
    r'(?:password|passwd|api[_-]?key|token|secret|cookie|authorization|パスワード)["\x27\\\s]*[:=：]|'
    r"-----BEGIN [^-]*PRIVATE KEY|\b(?:AKIA|ASIA)[A-Z0-9]{16}",
    re.IGNORECASE,
)
SSE_BOUNDARY = re.compile(rb"\r?\n\r?\n")


def redact(value):
    if CREDENTIAL.search(value):
        return "[REDACTED]"
    return "[TOO_LARGE]" if len(value.encode()) > 64000 else value


def attr(key, value):
    kind = (
        "boolValue"
        if type(value) is bool
        else "intValue"
        if type(value) is int
        else "stringValue"
    )
    return {"key": key, "value": {kind: str(value) if type(value) is int else value}}


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False).encode()).hexdigest()


def delegation(key, header, path, trace_id):
    if not key or not header or len(header) > 1024:
        return {}
    payload, _, mac = header.partition(".")
    if not re.fullmatch(r"[a-f0-9]{64}", mac):
        return {}
    if not hmac.compare_digest(
        hmac.new(key, payload.encode(), "sha256").hexdigest(), mac
    ):
        return {}
    try:
        claim = json.loads(
            base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
        )
        now = int(time.time() * 1000)
        if (
            claim["route"] == path
            and trace_id
            and claim["traceId"] == trace_id
            and TURN_ID.fullmatch(claim["id"])
            and ("requestId" not in claim or RETRY_KEY.fullmatch(claim["requestId"]))
            and claim["role"] in ("final", "child")
            and claim["purpose"] in ("online", "experiment")
            and type(claim["archiveAllowed"]) is bool
            and type(claim["evaluationAllowed"]) is bool
            and type(claim["expires"]) is int
            and now < claim["expires"] <= now + 120000
        ):
            return claim
    except (ValueError, TypeError, KeyError):
        pass
    return {}


def delegated_headers(
    key,
    *,
    path,
    traceparent,
    turn_id,
    role,
    purpose,
    evaluation_allowed=False,
    archive_allowed=False,
    request_id=None,
):
    """Build a signed turn context for an authenticated in-process caller."""
    trace_id = TRACEPARENT.fullmatch(traceparent)[1]
    claim = {
        "id": turn_id,
        "route": path,
        "traceId": trace_id,
        "role": role,
        "purpose": purpose,
        "evaluationAllowed": evaluation_allowed,
        "archiveAllowed": archive_allowed,
        "expires": int(time.time() * 1000) + 120000,
    }
    if request_id is not None:
        claim["requestId"] = request_id
    payload = base64.urlsafe_b64encode(json.dumps(claim).encode()).rstrip(b"=")
    mac = hmac.new(key, payload, "sha256").hexdigest()
    return {
        "traceparent": traceparent,
        "X-Turn-Delegation": f"{payload.decode()}.{mac}",
    }


class Result:
    def __init__(self):
        self.status = None
        self.stream = False
        self.delivered = False
        self.completed = False
        self.failed = False
        self.body = b""
        self.answer = ""

    def inspect(self, chunk, more):
        self.body += chunk
        if self.stream:
            while match := SSE_BOUNDARY.search(self.body):
                packet, self.body = self.body[: match.start()], self.body[match.end() :]
                payload = b"\n".join(
                    line[5:].removeprefix(b" ")
                    for line in packet.splitlines()
                    if line.startswith(b"data:")
                )
                try:
                    event = json.loads(payload)
                except (ValueError, UnicodeError):
                    continue
                if not isinstance(event, dict):
                    continue
                name, content = event.get("event"), event.get("content")
                if name in ("RunError", "RunCancelled", "RunPaused"):
                    self.failed = True
                if (
                    name == "RunContent"
                    and not self.completed
                    and isinstance(content, str)
                ):
                    self.answer += content
                if name == "RunCompleted" and not self.completed:
                    self.completed = True
                    if isinstance(content, str) and content.strip():
                        self.answer = content
        elif not more:
            try:
                response = json.loads(self.body)
            except (ValueError, UnicodeError):
                return
            if isinstance(response, dict):
                content = response.get("content")
                if isinstance(content, str):
                    self.answer = content
                self.failed = bool(response.get("error")) or response.get("status") in (
                    "ERROR",
                    "CANCELLED",
                    "PAUSED",
                    "error",
                    "cancelled",
                    "paused",
                )
                self.completed = True


class TurnMiddleware:
    def __init__(self, app, *, path, agent, release=None):
        self.app = app
        self.path = path
        self.agent = agent
        self.release = release
        self.endpoint = os.getenv("APP_OTLP_HTTP")
        key_file = os.getenv("TURN_DELEGATION_KEY_FILE")
        self.key = Path(key_file).read_bytes() if key_file else None
        if self.key is not None and len(self.key) < 32:
            raise ValueError("Turn delegation key must contain at least 32 bytes")
        self.recent = {}

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] != "http"
            or scope["path"] != self.path
            or scope["method"] != "POST"
        ):
            return await self.app(scope, receive, send)
        request = Request(scope, receive)
        try:
            body = await request.body()
        except ClientDisconnect:
            return
        async with request.form() as form:
            question, session, user = (
                form.get(key) for key in ("message", "session_id", "user_id")
            )
        if not isinstance(question, str):
            question = ""
        trace = TRACEPARENT.fullmatch(request.headers.get("traceparent", ""))
        trace_id, parent, flags = trace.groups() if trace else (None, None, "01")
        if trace_id == "0" * 32 or parent == "0" * 16:
            trace_id, parent, flags = None, None, "01"
        delegation_header = request.headers.get("x-turn-delegation")
        claim = delegation(self.key, delegation_header, self.path, trace_id)
        if delegation_header is not None and not claim:
            return await JSONResponse({"error": "invalid_turn_delegation"}, 403)(
                scope, receive, send
            )
        role = claim.get("role", "final")
        purpose = claim.get("purpose", "online")
        archive_allowed = role == "final" and claim.get("archiveAllowed", False)
        evaluation_allowed = claim.get("evaluationAllowed", False)
        turn_id = claim.get("id") or secrets.token_hex(16)
        origin_trace_id = trace_id
        trace_id = trace_id or secrets.token_hex(16)
        span_id = secrets.token_hex(8)
        started = time.time_ns()
        result = Result()
        retry = (
            claim.get("requestId")
            or claim.get("id")
            or request.headers.get("idempotency-key")
        )
        entry = None
        if retry is not None:
            if not RETRY_KEY.fullmatch(retry):
                return await JSONResponse({"error": "invalid_idempotency_key"}, 400)(
                    scope, receive, send
                )
            key = digest([str(session), str(user), claim.get("id"), retry])
            fingerprint = digest(
                [question, purpose, role, archive_allowed, evaluation_allowed]
            )
            now = time.monotonic()
            self.recent = {
                k: v
                for k, v in self.recent.items()
                if v["pending"] or v["expires"] > now
            }
            entry = self.recent.get(key)
            if entry:
                turn_id, trace_id = entry["id"], entry["trace"]
                if (
                    entry["fingerprint"] != fingerprint
                    or entry["pending"]
                    or entry["success"]
                ):
                    response = JSONResponse(
                        {"error": "turn_already_submitted"},
                        409,
                        {
                            "X-Trace-Id": trace_id,
                            "X-Turn-Id": turn_id,
                        },
                    )
                    return await response(scope, receive, send)
            else:
                if len(self.recent) >= 4096:
                    return await JSONResponse({"error": "turn_cache_full"}, 503)(
                        scope, receive, send
                    )
                entry = {"id": turn_id, "trace": trace_id, "fingerprint": fingerprint}
                self.recent[key] = entry
            entry["pending"] = True

        headers = [
            (key, value)
            for key, value in scope["headers"]
            if key.lower() not in (b"traceparent", b"x-turn-delegation")
        ]
        headers.append((b"traceparent", f"00-{trace_id}-{span_id}-{flags}".encode()))
        forwarded_body = False

        async def forward_receive():
            nonlocal forwarded_body
            if not forwarded_body:
                forwarded_body = True
                return {"type": "http.request", "body": body, "more_body": False}
            event = await receive()
            if event["type"] == "http.disconnect" and not result.delivered:
                result.failed = True
            return event

        async def track_send(message):
            if message["type"] == "http.response.start":
                result.status = message["status"]
                result.stream = any(
                    key.lower() == b"content-type" and b"text/event-stream" in value
                    for key, value in message["headers"]
                )
                message = {
                    **message,
                    "headers": [
                        *message["headers"],
                        (b"x-turn-id", turn_id.encode()),
                        (b"x-trace-id", trace_id.encode()),
                        (b"x-turn-span-id", span_id.encode()),
                    ],
                }
                if self.release:
                    message["headers"].append(
                        (b"x-agent-release", self.release.encode())
                    )
            if message["type"] == "http.response.body":
                more = message.get("more_body", False)
                if result.status and 200 <= result.status < 300:
                    result.inspect(message.get("body", b""), more)
                await send(message)
                if not more:
                    result.delivered = True
            else:
                await send(message)

        try:
            await self.app({**scope, "headers": headers}, forward_receive, track_send)
        finally:
            success = (
                result.delivered
                and not result.failed
                and result.status is not None
                and 200 <= result.status < 300
                and result.completed
                and bool(result.answer.strip())
            )
            if entry is not None:
                entry.update(
                    pending=False, success=success, expires=time.monotonic() + 900
                )
            if self.endpoint:
                outcome = (
                    "success"
                    if success
                    else (
                        "failed"
                        if result.delivered and (result.failed or result.status >= 400)
                        else "incomplete"
                    )
                )
                values = {
                    "lab.turn.id": turn_id,
                    "lab.session.id": digest([str(session), str(user)])
                    if session
                    else turn_id,
                    "lab.route": self.path,
                    "lab.agent.id": self.agent,
                    "lab.agent.release": self.release,
                    "lab.role": role,
                    "lab.purpose": purpose,
                    "lab.fixture": claim.get("fixture") is True,
                    "lab.outcome": outcome,
                    "lab.body_allowed": archive_allowed,
                    "lab.evaluation_allowed": evaluation_allowed,
                    "http.response.status_code": result.status
                    if result.delivered
                    else None,
                }
                if success and archive_allowed:
                    values.update(
                        {
                            "lab.body.question": redact(question),
                            "lab.body.answer": redact(result.answer),
                        }
                    )
                if success and role == "final" and evaluation_allowed:
                    values.update(
                        {
                            "lab.eval.question": redact(question),
                            "lab.eval.answer": redact(result.answer),
                        }
                    )
                span = {
                    "traceId": trace_id,
                    "spanId": span_id,
                    "name": "agent.turn" if role == "final" else "agent.run",
                    "kind": 2,
                    "startTimeUnixNano": str(started),
                    "endTimeUnixNano": str(time.time_ns()),
                    "status": {"code": 1 if success else 2},
                    "attributes": [
                        attr(key, value)
                        for key, value in values.items()
                        if value is not None
                    ],
                }
                if parent and origin_trace_id == trace_id:
                    span["parentSpanId"] = parent
                await self.export(span)

    async def export(self, span):
        payload = {
            "resourceSpans": [
                {
                    "resource": {"attributes": [attr("service.name", "agno-general")]},
                    "scopeSpans": [
                        {"scope": {"name": "kensan.agent-turn"}, "spans": [span]}
                    ],
                }
            ]
        }
        try:
            async with httpx.AsyncClient(timeout=3, trust_env=False) as client:
                (await client.post(self.endpoint, json=payload)).raise_for_status()
        except httpx.HTTPError:
            import logging

            logging.getLogger(__name__).warning("agent turn: OTLP export failed")
