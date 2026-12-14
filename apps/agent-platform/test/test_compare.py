import gzip
import json
import unittest
from contextlib import ExitStack, contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from evaluation.compare import Target, code_scores, compare, rescore
from evaluation.dataset import Reader, snapshot, timestamp
from langfuse import Langfuse
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import (
    ExportTraceServiceRequest,
)
from turn.asgi import delegation

VERSION = "2025-01-01T00:00:00Z"
BASELINE = "a" * 64
CANDIDATE = "b" * 64
KEY = b"test-only-turn-key-with-at-least-32-bytes"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, value=None, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        for key, data in (headers or {}).items():
            self.send_header(key, data)
        self.end_headers()
        if value is not None:
            self.wfile.write(json.dumps(value).encode())

    def payload(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        return (
            gzip.decompress(body)
            if self.headers.get("Content-Encoding") == "gzip"
            else body
        )


@contextmanager
def server(handler):
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as http:
        thread = Thread(
            target=http.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
        )
        thread.start()
        try:
            yield f"http://127.0.0.1:{http.server_port}"
        finally:
            http.shutdown()
            thread.join()


def attrs(span):
    return {attr.key: attr.value.string_value for attr in span.attributes}


def metadata(span):
    prefix = "langfuse.observation.metadata."
    return {
        key.removeprefix(prefix): json.loads(value)
        for key, value in attrs(span).items()
        if key.startswith(prefix)
    }


class Services:
    def __init__(self, stack, suite, *, failure=None, mismatch=None):
        self.calls = {BASELINE: [], CANDIDATE: []}
        self.dataset_queries = []
        self.unexpected = []
        self.spans = []
        self.scores = []
        self.saved = {}
        reference = 1995 if suite == "year" else "synthetic answer"
        regression_references = {1: 8, 3: ["synthetic answer"], 4: 8}
        rows = [
            {
                "id": f"i{n}",
                "datasetName": "synthetic",
                "datasetId": "test-set",
                "status": "ACTIVE",
                "input": f"Synthetic question {n}",
                "expectedOutput": regression_references.get(n, reference)
                if suite == "regression"
                else reference,
                "metadata": {
                    "case": f"case-{n}",
                    "check": "year"
                    if suite == "year"
                    else "contains"
                    if n == 3
                    else "exact",
                    "role": "final",
                    "purpose": "experiment",
                    "outcome": "success",
                    "evaluation_allowed": "true",
                },
                "createdAt": VERSION,
                "updatedAt": VERSION,
                "version": VERSION,
                "mediaReferences": [],
            }
            for n in range(6)
        ]
        state = self

        class LangfuseHTTP(Handler):
            def do_GET(self):
                url = urlsplit(self.path)
                query = parse_qs(url.query)
                if url.path == "/api/public/dataset-items":
                    state.dataset_queries.append(query)
                    page = int(query["page"][0])
                    self.reply(
                        200,
                        {
                            "data": rows[(page - 1) * 3 : page * 3],
                            "meta": {
                                "page": page,
                                "totalPages": 2,
                                "totalItems": 6,
                                "limit": 100,
                            },
                        },
                    )
                elif url.path == "/api/public/projects":
                    self.reply(
                        200,
                        {
                            "data": [
                                {
                                    "id": "test-project",
                                    "name": "Synthetic",
                                    "metadata": {},
                                    "organization": {
                                        "id": "test-org",
                                        "name": "Synthetic",
                                    },
                                }
                            ]
                        },
                    )
                elif url.path == "/api/public/experiment-items":
                    run = state.saved[query["experimentId"][0]]
                    first = "cursor" not in query
                    self.reply(
                        200,
                        {
                            "data": run[:3] if first else run[3:],
                            "meta": {"cursor": "next" if first else None},
                        },
                    )
                else:
                    state.unexpected.append(("GET", url.path))
                    self.reply(404)

            def do_POST(self):
                if self.path == "/api/public/otel/v1/traces":
                    packet = ExportTraceServiceRequest.FromString(self.payload())
                    state.spans.extend(
                        span
                        for resource in packet.resource_spans
                        for scope in resource.scope_spans
                        for span in scope.spans
                    )
                    self.reply(200)
                elif self.path == "/api/public/scores":
                    state.scores.extend(json.loads(self.payload()))
                    self.reply(202, {"message": "Accepted"})
                else:
                    state.unexpected.append(("POST", self.path))
                    self.reply(404)

        def agent(release):
            class AgentHTTP(Handler):
                def do_POST(self):
                    body = json.loads(self.payload())
                    _, trace, parent, _ = self.headers["traceparent"].split("-")
                    claim = delegation(
                        KEY, self.headers["X-Turn-Delegation"], self.path, trace
                    )
                    if self.path != "/demo/app" or not claim:
                        self.reply(403, {})
                        return
                    state.calls[release].append(
                        (body, trace, parent, claim, self.headers["X-Chat-Id"])
                    )
                    n = len(state.calls[release]) - 1
                    headers = {
                        "X-Agent-Release": "f" * 64
                        if mismatch == (release, n)
                        else release,
                        "X-Trace-Id": trace,
                        "X-Turn-Id": claim["id"],
                        "X-Turn-Span-Id": uuid4().hex[:16],
                    }
                    if failure == (release, n):
                        self.reply(502, {"error": "mock_agent_failed"}, headers)
                    else:
                        answer = "synthetic answer"
                        if suite == "year":
                            answer = (
                                "1996" if (release, n) == (CANDIDATE, 0) else "1995"
                            )
                        elif n in (1, 4):
                            answer = "9" if (release, n) == (CANDIDATE, 4) else "8"
                        self.reply(
                            200,
                            {"status": 200, "output": answer, "model": "an alias"},
                            headers,
                        )

            return Target(stack.enter_context(server(AgentHTTP)) + "/demo/app", release)

        url = stack.enter_context(server(LangfuseHTTP))
        self.fixed = snapshot(
            Reader(url, "test-public", "test-secret"), "synthetic", VERSION
        )
        self.lf = Langfuse(
            base_url=url, public_key=f"test-{uuid4().hex}", secret_key="test-secret"
        )
        stack.callback(self.lf.shutdown)
        self.baseline, self.candidate = agent(BASELINE), agent(CANDIDATE)

    def run(self, suite):
        return compare(self.lf, self.fixed, suite, self.baseline, self.candidate, KEY)

    def tasks(self, experiment_id=None):
        return [
            span
            for span in self.spans
            if span.name == "experiment-item-task"
            and (
                experiment_id is None
                or attrs(span)["langfuse.experiment.id"] == experiment_id
            )
        ]

    def save_for_rescore(self, experiment_id):
        # Model the public GET from the spans exported by the actual SDK.
        items = []
        for span in self.tasks(experiment_id):
            data = attrs(span)
            items.append(
                {
                    "id": span.span_id.hex(),
                    "traceId": span.trace_id.hex(),
                    "startTime": VERSION,
                    "environment": "sdk-experiment",
                    "level": data.get("langfuse.observation.level", "DEFAULT"),
                    "experimentId": experiment_id,
                    "experimentName": "test-run",
                    "experimentItemId": data["langfuse.experiment.item.id"],
                    "experimentDatasetId": "test-set",
                    "experimentItemVersion": VERSION,
                    "experimentMetadata": json.loads(
                        data["langfuse.experiment.metadata"]
                    ),
                    "metadata": metadata(span),
                    "output": data["langfuse.observation.output"],
                    "expectedOutput": data["langfuse.experiment.item.expected_output"],
                }
            )
        self.saved[experiment_id] = items


class CompareTest(unittest.TestCase):
    def test_regression_one_failure_keeps_all_twelve_attempts(self):
        with ExitStack() as stack:
            svc = Services(stack, "regression", failure=(CANDIDATE, 2))
            with self.assertLogs("langfuse", level="ERROR"):
                report = svc.run("regression")
            self.assertEqual(
                (report["attempted"], report["succeeded"], report["status"]),
                (12, 11, "incomplete"),
            )
            self.assertEqual(
                [run["variant"] for run in report["runs"]], ["baseline", "candidate"]
            )
            self.assertEqual(
                report["runs"][1]["attempts"][2]["status"], "agent_http_502"
            )
            self.assertEqual(len({run["experiment_id"] for run in report["runs"]}), 2)
            self.assertEqual(
                [len(svc.tasks(run["experiment_id"])) for run in report["runs"]], [6, 6]
            )
            self.assertEqual(
                {span.name for span in svc.spans},
                {"experiment-item-run", "experiment-item-task"},
            )
            all_calls = svc.calls[BASELINE] + svc.calls[CANDIDATE]
            self.assertEqual(len({call[3]["id"] for call in all_calls}), 12)
            self.assertEqual(len({call[4] for call in all_calls}), 12)
            for release, calls in svc.calls.items():
                expected = [{"input": f"Synthetic question {n}"} for n in range(6)]
                self.assertEqual([call[0] for call in calls], expected)
                for n, (_, trace, parent, claim, _) in enumerate(calls):
                    self.assertEqual(
                        (
                            claim["role"],
                            claim["purpose"],
                            claim["archiveAllowed"],
                            claim["evaluationAllowed"],
                        ),
                        ("final", "experiment", False, True),
                    )
                    (task,) = [
                        span for span in svc.tasks() if span.span_id.hex() == parent
                    ]
                    self.assertEqual(task.trace_id.hex(), trace)
                    data = attrs(task)
                    self.assertEqual(data["langfuse.experiment.item.id"], f"i{n}")
                    self.assertEqual(
                        json.loads(data["langfuse.experiment.item.metadata"])["case"],
                        f"case-{n}",
                    )
                    self.assertEqual(data["langfuse.experiment.item.version"], VERSION)
                    experiment_metadata = json.loads(
                        data["langfuse.experiment.metadata"]
                    )
                    self.assertEqual(experiment_metadata["agent_release"], release)
                    self.assertEqual(
                        experiment_metadata["dataset_sha256"], svc.fixed.digest
                    )

            eligible = []
            for span in svc.spans:
                data = metadata(span)
                if all(
                    data.get(key) == value
                    for key, value in {
                        "role": "final",
                        "purpose": "experiment",
                        "outcome": "success",
                        "evaluation_allowed": "true",
                        "suite": "regression",
                    }.items()
                ):
                    self.assertEqual(span.name, "experiment-item-task")
                    eligible.append((span.trace_id.hex(), span.span_id.hex()))
            self.assertEqual(len(eligible), 11)
            self.assertCountEqual(
                eligible,
                [(score["traceId"], score["observationId"]) for score in svc.scores],
            )
            self.assertTrue(
                all(score["name"] == "contract_pass" for score in svc.scores)
            )
            wrong = report["runs"][1]["attempts"][4]["observation_id"]
            self.assertEqual(
                [score["observationId"] for score in svc.scores if score["value"] == 0],
                [wrong],
            )
            self.assertEqual(
                [query["page"] for query in svc.dataset_queries], [["1"], ["2"]]
            )
            self.assertTrue(
                all(query["version"] == [VERSION] for query in svc.dataset_queries)
            )
            self.assertEqual(svc.unexpected, [])

            experiment = report["runs"][1]["experiment_id"]
            svc.save_for_rescore(experiment)
            for item in svc.saved[experiment]:
                if item["experimentItemId"] in ("i1", "i4"):
                    self.assertEqual(item["expectedOutput"], "8")
                    item["expectedOutput"] = 8
            originals = list(svc.scores[6:])
            self.assertEqual(
                rescore(svc.lf, experiment, timestamp(report["from_start_time"])),
                {
                    "experiment_id": experiment,
                    "rescored": 5,
                    "failed_items": 1,
                },
            )
            self.assertCountEqual(
                [json.dumps(score, sort_keys=True) for score in svc.scores[11:]],
                [json.dumps(score, sort_keys=True) for score in originals],
            )
            self.assertEqual(sum(map(len, svc.calls.values())), 12)

    def test_release_mismatch_stops_both_versions(self):
        with ExitStack() as stack:
            svc = Services(stack, "regression", mismatch=(BASELINE, 1))
            with self.assertLogs("langfuse", level="ERROR"):
                report = svc.run("regression")
            self.assertEqual(
                (report["attempted"], report["succeeded"], report["status"]),
                (2, 1, "release_mismatch"),
            )
            self.assertEqual(len(report["runs"]), 1)
            self.assertEqual(
                [item["status"] for item in report["runs"][0]["attempts"]],
                ["success", "release_mismatch", *(["not_attempted"] * 4)],
            )
            self.assertEqual([len(calls) for calls in svc.calls.values()], [2, 0])
            self.assertEqual(len(svc.scores), 1)

    def test_integer_year_references_run_and_rescore_existing_observations(self):
        with ExitStack() as stack:
            svc = Services(stack, "year")
            report = svc.run("year")
            self.assertEqual(
                (report["attempted"], report["succeeded"], report["status"]),
                (12, 12, "complete"),
            )
            self.assertEqual(len(svc.scores), 24)
            self.assertEqual(
                {score["metadata"]["evaluator_version_id"] for score in svc.scores},
                {"year-v1"},
            )
            self.assertCountEqual(
                [(score["name"], score["value"]) for score in svc.scores],
                [("year_result", "correct"), ("year_exact", 1)] * 11
                + [("year_result", "incorrect"), ("year_exact", 0)],
            )
            self.assertTrue(
                all(metadata(task)["suite"] == "year" for task in svc.tasks())
            )

            experiment = report["runs"][1]["experiment_id"]
            svc.save_for_rescore(experiment)
            saved = svc.saved[experiment]
            self.assertEqual({item["expectedOutput"] for item in saved}, {"1995"})
            for item in saved:
                if item["experimentItemId"] in ("i0", "i1"):
                    item["expectedOutput"] = 1995
            original_scores = [
                json.dumps(score, sort_keys=True) for score in svc.scores[12:]
            ]
            self.assertEqual(
                rescore(svc.lf, experiment, timestamp(report["from_start_time"])),
                {"experiment_id": experiment, "rescored": 6, "failed_items": 0},
            )
            self.assertCountEqual(
                [json.dumps(score, sort_keys=True) for score in svc.scores[24:]],
                original_scores,
            )
            self.assertEqual(sum(map(len, svc.calls.values())), 12)

    def test_code_result_categories(self):
        for answer, expected in (
            ("1995", "correct"),
            ("1996", "incorrect"),
            ("UNKNOWN", "abstain"),
            ("The year is 1995.", "format_error"),
        ):
            for reference in ("1995", 1995):
                with self.subTest(answer=answer, reference=reference):
                    self.assertEqual(
                        code_scores("year", "year", answer, reference)[0][1], expected
                    )
        self.assertEqual(
            code_scores("regression", "contains", "Wet weather [B2]", ["wet", "B2"])[0][
                1
            ],
            1,
        )
        self.assertEqual(
            code_scores("regression", "contains", "Wet weather", ["wet", "B2"])[0][1], 0
        )
        self.assertEqual(code_scores("regression", "exact", "approx. 8", "8")[0][1], 0)

    def test_invalid_year_reference_types_and_values(self):
        for reference in (True, 1995.0, -1995, 999, 10000, " 1995 ", "１９９５"):
            with (
                self.subTest(reference=reference),
                self.assertRaisesRegex(ValueError, "invalid check or reference"),
            ):
                code_scores("year", "year", "1995", reference)

    def test_exact_integer_reference(self):
        for answer, reference, expected in (
            (" 8 ", 8, 1),
            ("9", 8, 0),
            ("8.0", 8, 0),
            ("0", 0, 1),
            ("-8", -8, 1),
        ):
            with self.subTest(answer=answer, reference=reference):
                self.assertEqual(
                    code_scores("regression", "exact", answer, reference)[0][1],
                    expected,
                )
        for reference in (True, False, 8.0):
            with (
                self.subTest(reference=reference),
                self.assertRaisesRegex(ValueError, "invalid check or reference"),
            ):
                code_scores("regression", "exact", "8", reference)


if __name__ == "__main__":
    unittest.main()
