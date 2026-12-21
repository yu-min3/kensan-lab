"""Synthetic public API fixture and integration tests for Evaluation Studio."""

import argparse
import base64
import json
import unittest
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

from .results import LangfuseReader
from .server import Handler

PUBLIC = "synthetic-project-reader"
SECRET = "synthetic-private-credential"
AUTH = "Basic " + base64.b64encode(f"{PUBLIC}:{SECRET}".encode()).decode()
SINCE = "2026-01-01T00:00:00Z"
START = "2026-01-02T00:00:00Z"


def item(variant, case, trace_id, observation_id, *, failed=False):
    return {
        "id": observation_id, "traceId": trace_id, "startTime": START, "endTime": START,
        "level": "ERROR" if failed else "DEFAULT", "environment": "sdk-experiment",
        "experimentId": f"run-{variant}", "experimentName": f"Example {variant}",
        "experimentItemId": f"dataset-item-{case}", "experimentDatasetId": "examples",
        "experimentItemVersion": SINCE, "experimentItemMetadata": {"case": case},
        "input": f"合成の質問 {case}", "output": None if failed else f"{variant} の回答 <b>{case}</b>",
        "expectedOutput": '"合成の期待値"',
        "metadata": {"outcome": "success", "agent_turn_span_id": "c" * 16, "ignored": SECRET} if not failed else {},
        "experimentMetadata": {
            "comparison_id": "a10" * 10 + "ab", "variant": variant, "dataset_name": "合成のサポート設問",
            "dataset_version": SINCE, "dataset_sha256": "b9" * 32,
            "agent_release": ("2d" if variant == "baseline" else "3c") * 32,
            "suite": "regression", "code_evaluator_version": "contract-v1",
        },
    }


def score(identifier, item, value, version, *, name="contract_pass", **subject):
    return {
        "id": identifier, "name": name, "value": value, "updatedAt": START,
        "source": "API" if name == "contract_pass" else "EVAL",
        "dataType": "NUMERIC" if name == "contract_pass" else "CATEGORICAL",
        "subject": {"kind": "observation", "id": item["id"], "traceId": item["traceId"], **subject},
        "metadata": {"evaluator_version_id": version, "ignored": SECRET},
    }


def observation(trace, identifier, parent, kind, second, **fields):
    return {
        "traceId": trace, "id": identifier * 16, "parentObservationId": parent * 16,
        "type": kind, "level": "DEFAULT", "startTime": f"2026-01-02T00:00:{second:02}Z", **fields,
    }


def fixture(*, stopped=False):
    baseline = [item("baseline", f"ケース {number}", format(number, "032x"), "d" * 16) for number in range(1, 6)]
    candidate = [item("candidate", f"ケース {number}", format(number + 10, "032x"), "d" * 16, failed=number == 4)
                 for number in (1, 3, 4, 5)]
    scores = [score(f"base-{i}", row, int(i != 4), "contract-v1") for i, row in enumerate(baseline)]
    scores.extend([
        score("candidate-1", candidate[0], 1, "contract-v2"),
        score("candidate-5", candidate[3], 1, "contract-v1"),
        score("trace-only", candidate[1], 1, "contract-v1", kind="trace"),
        score("wrong-observation", candidate[1], 1, "contract-v1", id="b" * 16),
        score("judge-no-version", baseline[0], "complete", None, name="outcome"),
        score("judge-versioned", candidate[0], "complete", "judge-rev-4", name="outcome"),
    ])
    observations = [
        # P09 maps the response ID to the native model field and keeps the
        # requested alias as explicit metadata. Langfuse returns both fields.
        observation(baseline[0]["traceId"], "3", "c", "SPAN", 1, model="unrelated-span"),
        observation(baseline[0]["traceId"], "9", "3", "GENERATION", 4, model="sample-model-2026",
                    promptName="synthetic-answer", promptVersion=3),
        observation(baseline[0]["traceId"], "7", "3", "GENERATION", 2, model="sample-model-2026",
                    metadata={"model_requested": "sample-alias"}, promptName="synthetic-plan", promptVersion=2),
        observation(baseline[0]["traceId"], "8", "3", "GENERATION", 3, model="sample-model-2026",
                    promptName="synthetic-plan", promptVersion=2),
        observation(candidate[0]["traceId"], "4", "c", "GENERATION", 2, model="sample-model-2027",
                    promptName="synthetic-answer", promptVersion=4),
        observation(baseline[0]["traceId"], "5", "d", "GENERATION", 3, model="unrelated-judge",
                    promptName="unrelated-judge", promptVersion=1),
        observation(candidate[1]["traceId"], "6", "c", "GENERATION", 2, model=None,
                    metadata={"model_requested": "request-only"}),
    ]
    if stopped:
        baseline.append(item("baseline", "ケース 6", format(6, "032x"), "d" * 16))
        candidate = [candidate[0]]
        scores = [scores[0], score("candidate-1", candidate[0], 1, "contract-v1")]
        for number in range(2, 7):
            failed = item("candidate", f"ケース {number}", format(number + 10, "032x"), "d" * 16, failed=True)
            failed["metadata"]["failure_reason"] = "release_mismatch" if number == 2 else "not_attempted"
            candidate.append(failed)
    return {
        "/api/public/experiment-items": [baseline, [], candidate],
        "/api/public/v3/scores": [scores[:4], scores[4:]],
        "/api/public/v2/observations": [observations[:1], observations[1:]],
    }


class Upstream(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path)
        query = parse_qs(path.query)
        cursor = query.get("cursor", [None])[0]
        self.server.requests.append((self.command, path.path, cursor, self.headers.get("Authorization")))
        if self.headers.get("Authorization") != AUTH or path.path not in self.server.pages:
            self.send_error(403)
            return
        fields = set(query.get("fields", [""])[0].split(","))
        required_fields = {
            "/api/public/experiment-items": {"core", "dataset", "io", "metadata", "itemMetadata", "experimentMetadata"},
            "/api/public/v3/scores": {"subject", "details"},
            "/api/public/v2/observations": {"core", "basic", "metadata", "model", "prompt"},
        }
        if not required_fields[path.path] <= fields:
            self.send_error(400)
            return
        pages = self.server.pages[path.path]
        index = 0 if cursor is None else int(cursor)
        next_cursor = str(index + 1) if index + 1 < len(pages) else None
        if self.server.repeat_cursor and index > 0:
            next_cursor = cursor
        body = json.dumps({"data": pages[index], "meta": {"cursor": next_cursor}}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        self.server.requests.append((self.command, self.path, None, None))
        self.send_error(405)

    def log_message(self, *_):
        pass


@contextmanager
def serve(handler):
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            yield server, f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def environment(*, stopped=False):
    with serve(Upstream) as (upstream, source), serve(Handler) as (studio, url):
        upstream.requests = []
        upstream.pages = fixture(stopped=stopped)
        upstream.repeat_cursor = False
        studio.allowed_hosts = {urlsplit(url).netloc}
        studio.reader = LangfuseReader(source, PUBLIC, SECRET, "synthetic-project", ui_base="https://example.test")
        studio.since = SINCE
        yield url, upstream


class StudioTest(unittest.TestCase):
    def test_read_only_join_at_every_cursor(self):
        with environment() as (url, upstream):
            with urlopen(url + "/data") as response:
                body = response.read().decode()
                self.assertEqual(response.headers["Cache-Control"], "no-store")
            for credential in (PUBLIC, SECRET, AUTH):
                self.assertNotIn(credential, body)
            cases = json.loads(body)["comparisons"][0]["cases"]
            self.assertEqual(len(cases), 5)
            left, right = (cases[0]["sides"][variant] for variant in ("baseline", "candidate"))
            self.assertEqual(left["scores"]["contract_pass"], [{"value": 1, "version": "contract-v1"}])
            self.assertEqual(right["scores"]["contract_pass"], [{"value": 1, "version": "contract-v2"}])
            self.assertEqual(left["models"], ["sample-model-2026"])
            self.assertEqual(right["models"], ["sample-model-2027"])
            self.assertEqual(left["requested_only_models"], [])
            self.assertEqual([(prompt["name"], prompt["version"]) for prompt in left["prompts"]], [
                ("synthetic-plan", 2), ("synthetic-plan", 2), ("synthetic-answer", 3),
            ])
            self.assertTrue(left["prompts"][0]["url"].endswith("?observation=" + "7" * 16))
            self.assertEqual(right["url"], "https://example.test/project/synthetic-project/traces/"
                             "0000000000000000000000000000000b?observation=dddddddddddddddd")
            self.assertNotIn("candidate", cases[1]["sides"])
            self.assertEqual(cases[2]["sides"]["candidate"]["scores"], {})
            self.assertEqual(cases[2]["sides"]["candidate"]["models"], [])
            self.assertEqual(cases[2]["sides"]["candidate"]["requested_only_models"], ["request-only"])
            self.assertEqual(cases[3]["sides"]["candidate"]["status"], "failed")
            requests_after_read = list(upstream.requests)
            self.assertEqual([(path, cursor) for _, path, cursor, _ in requests_after_read], [
                ("/api/public/experiment-items", None), ("/api/public/experiment-items", "1"),
                ("/api/public/experiment-items", "2"), ("/api/public/v3/scores", None),
                ("/api/public/v3/scores", "1"), ("/api/public/v2/observations", None),
                ("/api/public/v2/observations", "1"),
            ])
            self.assertTrue(all(method == "GET" and auth == AUTH for method, _, _, auth in requests_after_read))
            for method in ("POST", "PUT", "PATCH", "DELETE"):
                with self.assertRaises(HTTPError) as exc:
                    urlopen(Request(url + "/data", method=method))
                self.assertEqual(exc.exception.code, 405)
                self.assertEqual(exc.exception.headers["Allow"], "GET")
                exc.exception.close()
            with self.assertRaises(HTTPError) as exc:
                urlopen(Request(url + "/data", headers={"Host": "example.test"}))
            self.assertEqual(exc.exception.code, 403)
            exc.exception.close()
            self.assertEqual(upstream.requests, requests_after_read)

    def test_release_mismatch_preserves_unattempted_cases(self):
        with environment(stopped=True) as (url, _), urlopen(url + "/data") as response:
            comparison = json.load(response)["comparisons"][0]
        self.assertTrue(comparison["stopped"])
        outcomes = [case["sides"]["candidate"]["status"] for case in comparison["cases"]]
        self.assertEqual(outcomes, ["success", "release_mismatch", *["not_attempted"] * 4])

    def test_repeated_cursor_returns_generic_error(self):
        with environment() as (url, upstream):
            upstream.repeat_cursor = True
            with self.assertRaises(HTTPError) as exc:
                urlopen(url + "/data")
            with exc.exception as response:
                self.assertEqual(response.code, 502)
                self.assertEqual(json.load(response), {"error": "comparison_data_unavailable"})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serve", action="store_true", help="serve the synthetic Studio until stdin closes")
    parser.add_argument("--stopped", action="store_true", help="serve a comparison interrupted by a release mismatch")
    args = parser.parse_args()
    if args.serve:
        with environment(stopped=args.stopped) as (url, upstream):
            print(url, flush=True)
            try:
                input()
            except EOFError:
                pass
            print(json.dumps([(method, path, cursor) for method, path, cursor, _ in upstream.requests]), flush=True)
    else:
        unittest.main()
