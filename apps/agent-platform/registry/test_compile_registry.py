from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import yaml

from compile_registry import compile_registry, RegistryError


HERE = Path(__file__).resolve().parent
EXAMPLE = HERE / "example.yaml"


def run_registry(path):
    return subprocess.run(
        [sys.executable, HERE / "compile_registry.py", path],
        check=False,
        capture_output=True,
        text=True,
    )


class RegistryTests(unittest.TestCase):
    def setUp(self):
        self.document = yaml.safe_load(EXAMPLE.read_text(encoding="utf-8"))

    def run_document(self, document):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "registry.yaml"
            path.write_text(document, encoding="utf-8")
            return run_registry(path)

    def assert_invalid(self, text, expected):
        result = self.run_document(text)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn(expected, result.stderr)

    def test_public_routes_and_grants(self):
        result = run_registry(EXAMPLE)
        self.assertEqual(result.returncode, 0, result.stderr)
        values = json.loads(result.stdout)["agentPlatform"]
        agent_routes = values["routes"]["agents"]
        self.assertEqual(
            agent_routes,
            {
                "/agents/research/runs": {
                    "agent": "research",
                    "method": "POST",
                    "backend": {"namespace": "fixture-agents", "service": "research", "port": 8000},
                    "allowedSubjects": ["system:serviceaccount:fixture-clients:reports"],
                }
            },
        )
        model_routes = values["routes"]["models"]
        self.assertEqual(set(model_routes), {"/v1/chat/completions", "/v1/responses"})
        for route in model_routes.values():
            self.assertEqual(
                route,
                {
                    "method": "POST",
                    "models": {
                        "lab-small": {
                            "allowedSubjects": [
                                "system:serviceaccount:fixture-agents:research",
                                "system:serviceaccount:fixture-clients:demo",
                            ],
                            "provider": "openai",
                            "upstreamModel": "fixture-small",
                            "credentialRef": {"name": "fixture-provider", "key": "api-key"},
                        }
                    },
                },
            )
        self.assertEqual(
            values["releaseInputs"]["research"]["prompts"],
            {
                "answer": {"name": "research/answer", "version": 3},
                "plan": {"name": "research/plan", "version": 2},
            },
        )
        self.assertEqual(
            values["releaseInputs"]["research"]["config"], {"name": "research/config", "version": 1}
        )

    def test_same_input_and_reordered_registrations_emit_same_bytes(self):
        original = self.run_document(yaml.safe_dump(self.document))
        self.assertEqual(original.returncode, 0, original.stderr)
        self.assertEqual(original.stdout, run_registry(EXAMPLE).stdout)
        self.assertEqual(original.stdout, run_registry(EXAMPLE).stdout)

        for key in ("agents", "models", "callers", "toolPolicy"):
            self.document[key].reverse()
        self.document["models"][0]["apiPaths"].reverse()
        reordered = self.run_document(yaml.safe_dump(self.document, sort_keys=False))
        self.assertEqual(reordered.returncode, 0, reordered.stderr)
        self.assertEqual(original.stdout, reordered.stdout)

    def test_new_model_adds_only_its_route_and_permission(self):
        before = compile_registry(self.document)
        self.document["models"].append({
            "model": "lab-large",
            "provider": "openai",
            "upstreamModel": "fixture-large",
            "apiPaths": ["/v1/responses"],
            "credentialRef": {"name": "fixture-provider", "key": "api-key"},
        })
        self.document["callers"][1]["allowModels"].append("lab-large")
        after = compile_registry(self.document)
        expected = deepcopy(before)
        expected["agentPlatform"]["routes"]["models"]["/v1/responses"]["models"]["lab-large"] = {
            "allowedSubjects": ["system:serviceaccount:fixture-clients:demo"],
            "provider": "openai",
            "upstreamModel": "fixture-large",
            "credentialRef": {"name": "fixture-provider", "key": "api-key"},
        }
        self.assertEqual(set(after), {"agentPlatform"})
        self.assertEqual(after, expected)

    def test_release_tracks_only_the_agents_dependencies(self):
        first = compile_registry(self.document)["agentPlatform"]["releaseInputs"]["research"]
        self.document["agents"][0]["route"] = "POST /agents/research/stream"
        self.document["models"][0]["credentialRef"]["name"] = "rotated-credential"
        rebuilt = compile_registry(self.document)["agentPlatform"]["releaseInputs"]["research"]
        self.assertEqual(first, rebuilt)

        self.document["agents"][0]["prompts"]["answer"] = "research/answer@4"
        expected = deepcopy(first)
        expected["prompts"]["answer"]["version"] = 4
        changed = compile_registry(self.document)["agentPlatform"]["releaseInputs"]["research"]
        self.assertEqual(changed, expected)

    def test_rejects_unknown_references_at_the_cli(self):
        inputs = [
            ("fixture-clients/reports", "fixture-clients/unknown", "allowCallers"),
            ("lab-small", "lab-other", "allowModels"),
            ("note-search@2", "note-search@3", "tools"),
        ]
        for old_id, new_id, field in inputs:
            with self.subTest(field=field):
                text = EXAMPLE.read_text(encoding="utf-8").replace(f"[{old_id}]", f"[{new_id}]", 1)
                self.assert_invalid(text, f"{field}: unknown references {new_id}")

    def test_rejects_duplicate_path_between_distinct_agents(self):
        second = deepcopy(self.document["agents"][0])
        second.update({"agent": "search", "serviceAccount": "search", "service": "search:8000", "tools": []})
        self.document["agents"].append(second)
        self.assert_invalid(yaml.safe_dump(self.document), "duplicate public path /agents/research/runs")

    def test_rejects_known_tool_without_grant(self):
        self.document["toolPolicy"][0]["allowAgents"] = []
        self.assert_invalid(yaml.safe_dump(self.document), "tool note-search@2 is not permitted")

    def test_rejects_duplicate_yaml_key(self):
        self.assert_invalid(
            EXAMPLE.read_text(encoding="utf-8") + "\nmodels: []\n",
            "duplicate mapping key 'models'",
        )

    def test_rejects_malformed_yaml_at_the_cli(self):
        self.assert_invalid("schemaVersion: [1,}", "invalid YAML at line 1")

    def test_rejects_ambiguous_paths_and_mutable_versions(self):
        cases = (
            ("route", "POST /agents/research/../runs"),
            ("route", "POST /agents/research/%72uns"),
            ("route", "POST /v1/responses"),
            ("route", "GET /agents/research/runs"),
            ("image", "registry.example/research:latest"),
            ("prompts", {"answer": "research/answer@production"}),
        )
        for field, value in cases:
            with self.subTest(field=field, value=value):
                changed = deepcopy(self.document)
                changed["agents"][0][field] = value
                with self.assertRaisesRegex(RegistryError, rf"agents\[research\]\.{field}"):
                    compile_registry(changed)

    def test_runtime_model_grant_cannot_be_overridden_by_caller_registration(self):
        self.document["callers"].append({
            "caller": "fixture-agents/research",
            "allowModels": ["lab-small"],
        })
        with self.assertRaisesRegex(RegistryError, "grant runtime model access here only"):
            compile_registry(self.document)

    def test_empty_permissions_stay_empty(self):
        self.document["agents"][0]["allowCallers"] = []
        self.document["agents"][0]["allowModels"] = []
        self.document["callers"][1]["allowModels"] = []
        routes = compile_registry(self.document)["agentPlatform"]["routes"]
        self.assertEqual(routes["agents"]["/agents/research/runs"]["allowedSubjects"], [])
        self.assertEqual(
            routes["models"]["/v1/responses"]["models"]["lab-small"]["allowedSubjects"], []
        )


if __name__ == "__main__":
    unittest.main()
