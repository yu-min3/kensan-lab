import copy
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from evaluation.rules import Langfuse, audit_scores, reconcile

NAMES = ["required_capability", "outcome", "evidence_handling"]
VALUES = ["transformation", "complete", "not_needed"]
ONLINE = "agent-platform-online-v1"
REGRESSION = "agent-platform-regression-v1"
TRACE_ID = "c3" * 16
OBSERVATION_ID = "42" * 8


class RulesTest(unittest.TestCase):
    def setUp(self):
        self.rows = {"v2/evaluators": [], "v2/evaluation-rules": [], "v3/scores": []}
        self.posts = []
        self.requests = []
        self.fail_once = None
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def send_json(self, payload, status=200):
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                url = urlsplit(self.path)
                endpoint = url.path.removeprefix("/api/public/")
                query = parse_qs(url.query)
                fixture.requests.append((endpoint, query))
                rows = fixture.rows[endpoint]
                index = int(query.get("cursor", ["page-0"])[0].removeprefix("page-"))
                next_page = {"cursor": f"page-{index + 1}"} if index + 1 < len(rows) else {}
                self.send_json({"data": rows[index:index + 1], "meta": next_page})

            def do_POST(self):
                endpoint = self.path.removeprefix("/api/public/")
                row = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                fixture.posts.append((endpoint, copy.deepcopy(row)))
                if fixture.fail_once == row["name"]:
                    fixture.fail_once = None
                    self.send_json({}, status=503)
                    return
                row["id"] = f"{endpoint}-{len(fixture.rows[endpoint]) + 1}"
                if endpoint == "v2/evaluators":
                    row.update(status="active", versionId=row["id"] + "-version-1",
                               evaluationRuleAssignments=[])
                else:
                    attached = {r["evaluatorId"] for r in row["evaluatorAssignments"]}
                    for evaluator in fixture.rows["v2/evaluators"]:
                        if evaluator["id"] in attached:
                            evaluator["evaluationRuleAssignments"].append(
                                {"evaluationRuleId": row["id"]}
                            )
                    row["filter"].reverse()
                fixture.rows[endpoint].append(row)
                self.send_json(row, status=201)

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        self.api = Langfuse(f"http://127.0.0.1:{server.server_port}", "project", "secret")

    def reconcile(self, *, apply=False):
        return reconcile(self.api, "judge-test", "test-model", apply=apply)

    def test_dry_run_apply_and_reapply(self):
        plan, _, _ = self.reconcile()
        self.assertEqual(plan, {"create_evaluators": NAMES, "create_rules": [ONLINE, REGRESSION]})
        self.assertEqual(self.posts, [])
        self.reconcile(apply=True)
        plan, evaluators, rules = self.reconcile(apply=True)
        self.assertEqual(plan, {"create_evaluators": [], "create_rules": []})
        self.assertEqual(len(self.posts), 5)
        self.assertEqual(set(evaluators), set(NAMES))
        online = {"role": "final", "purpose": "online", "outcome": "success",
                  "evaluation_allowed": "true"}
        for name, filters in [
            (ONLINE, online),
            (REGRESSION, {**online, "purpose": "experiment", "suite": "regression"}),
        ]:
            rule = rules[name]
            self.assertCountEqual(rule["filter"], [
                {"type": "stringObject", "column": "metadata", "operator": "=",
                 "key": key, "value": value}
                for key, value in filters.items()
            ])
            self.assertTrue(rule["enabled"])
            self.assertEqual(rule["sampling"], 1)
            self.assertCountEqual(rule["evaluatorAssignments"], [
                {"evaluatorId": evaluator["id"], "variableMapping": None}
                for evaluator in evaluators.values()
            ])
        for evaluator in evaluators.values():
            self.assertEqual(evaluator["modelConfig"], {"provider": "judge-test", "model": "test-model"})
            self.assertEqual(evaluator["variableMapping"], [
                {"variable": "question", "source": "input"}, {"variable": "answer", "source": "output"},
            ])
            self.assertEqual(evaluator["outputDefinition"]["dataType"], "CATEGORICAL")

    def test_filters_exclude_unsupported_observations(self):
        _, _, rules = self.reconcile(apply=True)
        eligible = {"role": "final", "purpose": "online", "outcome": "success", "evaluation_allowed": "true"}
        cases = [
            ("allowed success", eligible, [ONLINE]),
            ("failed", {**eligible, "outcome": "error"}, []),
            ("unfinished", {**eligible, "outcome": "running"}, []),
            ("child", {**eligible, "role": "child"}, []),
            ("Judge", {**eligible, "role": "judge"}, []),
            ("opt-out", {**eligible, "evaluation_allowed": "false"}, []),
            ("different consent value", {**eligible, "evaluation_allowed": "True"}, []),
            ("missing outcome", {k: v for k, v in eligible.items() if k != "outcome"}, []),
            ("regression", {**eligible, "purpose": "experiment", "suite": "regression"}, [REGRESSION]),
            ("other experiment", {**eligible, "purpose": "experiment", "suite": "year"}, []),
        ]
        for label, metadata, expected_rules in cases:
            with self.subTest(label=label):
                targets = [name for name, rule in rules.items() if all(
                    metadata.get(condition["key"]) == condition["value"] for condition in rule["filter"]
                )]
                self.assertEqual(targets, expected_rules)
                self.assertEqual(sum(len(rules[name]["evaluatorAssignments"]) for name in targets),
                                 3 if expected_rules else 0)

    def test_partial_apply_is_resumable(self):
        self.fail_once = REGRESSION
        with self.assertRaisesRegex(ValueError, "HTTP 503"):
            self.reconcile(apply=True)
        plan, _, _ = self.reconcile(apply=True)
        self.assertEqual(plan, {"create_evaluators": [], "create_rules": [REGRESSION]})
        self.assertEqual(len(self.rows["v2/evaluation-rules"]), 2)
        self.assertEqual(len(self.rows["v2/evaluators"]), 3)

    def test_drift_and_duplicate_names_stop_before_writes(self):
        self.reconcile(apply=True)
        self.rows["v2/evaluation-rules"][0]["filter"] = []
        with self.assertRaisesRegex(ValueError, "existing evaluation rule differs"):
            self.reconcile(apply=True)
        self.rows["v2/evaluators"].append(copy.deepcopy(self.rows["v2/evaluators"][0]))
        with self.assertRaisesRegex(ValueError, "duplicate Langfuse resource"):
            self.reconcile(apply=True)
        self.assertEqual(len(self.posts), 5)

    def test_audit_retry_duplicates_exclusions_and_wrong_version(self):
        _, evaluators, rules = self.reconcile(apply=True)
        scores = self.rows["v3/scores"]
        complete = [
            {
                "id": f"score-{name}",
                "name": name,
                "source": "EVAL",
                "value": value,
                "dataType": "CATEGORICAL",
                "subject": {"kind": "observation", "id": OBSERVATION_ID, "traceId": TRACE_ID},
                "metadata": {
                    "evaluator_id": evaluators[name]["id"],
                    "evaluator_version_id": evaluators[name]["versionId"],
                    "evaluation_rule_id": rules[ONLINE]["id"],
                },
            }
            for name, value in zip(NAMES, VALUES)
        ]

        def audit(lane="online", **kwargs):
            return audit_scores(self.api, TRACE_ID, OBSERVATION_ID, lane, evaluators, rules, **kwargs)

        self.assertEqual(audit("excluded"), {
            "counts": dict.fromkeys(NAMES, 0), "missing": [], "duplicates": [], "unexpected": 0,
        })
        scores[:] = complete[:2]
        self.assertEqual(audit()["missing"], ["evidence_handling"])
        recovered = copy.deepcopy(complete[2])
        recovered["metadata"].pop("evaluation_rule_id")
        recovered["metadata"]["batch_action_id"] = "retry-action"
        scores.append(recovered)
        self.assertEqual(audit()["unexpected"], 1)
        self.assertEqual(audit(include_batch=True), {
            "counts": dict.fromkeys(NAMES, 1), "missing": [], "duplicates": [], "unexpected": 0,
        })
        scores.append({**complete[0], "id": "another-score"})
        self.assertEqual(audit(include_batch=True)["duplicates"], ["required_capability"])
        scores[:] = copy.deepcopy(complete)
        scores[1]["metadata"]["evaluator_version_id"] = "old-version"
        self.assertEqual(audit()["missing"], ["outcome"])
        self.assertEqual(audit()["unexpected"], 1)
        self.assertEqual(audit("regression")["unexpected"], 3)
        self.assertEqual(audit("excluded", include_batch=True)["unexpected"], 3)
        self.assertIn(("v3/scores", {
            "fields": ["subject,details"], "source": ["EVAL"], "traceId": [TRACE_ID],
            "observationId": [OBSERVATION_ID], "limit": ["100"], "cursor": ["page-2"],
        }), self.requests)
