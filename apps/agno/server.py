import json
import os
import re
from pathlib import Path

import httpx
from agno.agent import Agent
from agno.db.sqlite import SqliteDb
from agno.models.openai import OpenAIResponses
from agno.os import AgentOS
from openai import AsyncOpenAI
from openinference.instrumentation.agno import AgnoInstrumentor
from opentelemetry import propagate, trace
from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

provider = TracerProvider(resource=Resource.create({"service.name": "agno-general"}))
provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(insecure=True)))
trace.set_tracer_provider(provider)
AgnoInstrumentor().instrument(tracer_provider=provider)

async def token():
    return Path(os.getenv("WORKLOAD_TOKEN_FILE", "/identity/token")).read_text().strip()

sensitive = re.compile(
    r'bearer\s+|\bsk-[\w-]{10,}|\beyJ[\w-]+\.[\w-]+\.|'
    r'(?:password|passwd|api[_-]?key|token|secret|cookie|authorization|パスワード)["\x27\\\s]*[:=：]|'
    r'-----BEGIN .*PRIVATE KEY|\b(?:AKIA|ASIA)[A-Z0-9]{16}', re.I)


def capture(field, value):
    if os.getenv("LAB_CAPTURE") != "true":
        return
    text = json.dumps(value, ensure_ascii=False)
    if sensitive.search(text):
        text = "[REDACTED]"
    elif len(text) > 64000:
        text = "[TOO_LARGE]"
    trace.get_current_span().set_attribute("lab.body." + field, text)


async def trace_request(request):
    propagate.inject(request.headers)
    if os.getenv("LAB_CAPTURE") == "true" and request.url.path.endswith("/responses"):
        payload = json.loads(request.content)
        capture("context", {k: payload[k] for k in ("instructions", "input") if k in payload})

client = AsyncOpenAI(
    base_url=os.getenv("MODEL_GATEWAY_URL", "http://ai-router:8081/v1"),
    api_key=token,
    http_client=httpx.AsyncClient(event_hooks={"request": [trace_request]}),
)
class GatewayResponses(OpenAIResponses):
    def get_async_client(self):
        return client


notes = json.loads(Path(__file__).with_name("notes.json").read_text())

def search_notes(query: str) -> list[dict]:
    """Search the lab's curated technical notes by topic and return excerpts and source paths."""
    terms = query.casefold().split()
    scored = []
    for note in notes:
        searchable = " ".join([note["title"], note["excerpt"], *note["keywords"]]).casefold()
        score = sum(term in searchable for term in terms)
        if score:
            scored.append((score, note))
    result = [{k: note[k] for k in ("title", "source", "excerpt")}
            for _, note in sorted(scored, key=lambda row: -row[0])[:3]]

    capture("arguments", {"query": query})
    capture("result", result)
    return result


db = SqliteDb(db_file=os.getenv("AGNO_DB_PATH", "/state/agent.db"))
agent = Agent(
    id="general", name="General Agent",
    model=GatewayResponses(id="lab-small", store=False),
    db=db, add_history_to_context=True, num_history_runs=8, markdown=False,
    instructions=["質問に直接、自然な日本語で答える。以前の発言への質問は会話履歴を使う。",
                  "ラボのメモに関する質問では、短い検索語で search_notes を使い、出典のパスを添える。検索できるのは選定された技術ノートの抜粋だけ。"],
    tools=[search_notes],
)
app = AgentOS(agents=[agent], telemetry=False).get_app()
FastAPIInstrumentor.instrument_app(app, tracer_provider=provider, excluded_urls="health",
                                  exclude_spans=["receive", "send"])
