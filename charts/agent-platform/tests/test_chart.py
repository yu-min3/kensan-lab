"""Render and compare candidate revisions without a cluster or external services."""

from copy import deepcopy
import hashlib
import json
from pathlib import Path
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

import yaml


CHART = Path(__file__).resolve().parents[1]
REPO = CHART.parents[1]
PLATFORM = REPO / "apps" / "agent-platform"
FIXTURE = CHART / "tests" / "values.yaml"
REGISTRY = PLATFORM / "registry" / "example.yaml"
NAMESPACE = "fixture-agents"
RELEASE = "agent-platform"
AUDIENCE = "fixture-workload"
sys.path.insert(0, str(PLATFORM))

from registry.compile_registry import compile_registry
from release.pin import build as build_bundle, digest as bundle_digest


def objects(rendered):
    manifests = [doc for doc in yaml.safe_load_all(rendered) if doc]
    by_key = {(doc["kind"], doc["metadata"]["name"]): doc for doc in manifests}
    if len(by_key) != len(manifests):
        raise AssertionError("the chart rendered the same resource twice")
    return by_key


def invoke(*command):
    result = subprocess.run(command, capture_output=True, timeout=20, check=False)
    if result.returncode:
        raise RuntimeError(result.stderr.decode())
    return result.stdout


class ChartTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.judge_digest = "sha256:" + hashlib.sha256(b"synthetic-key-for-render-only").hexdigest()
        self.key_file = self.root / "judge.sha256"
        self.key_file.write_text(self.judge_digest, encoding="utf-8")
        self.bundle = self.write_bundle("baseline", REGISTRY)
        self.verified_digest = bundle_digest(self.bundle.read_bytes())
        self.binding = self.write_binding("baseline", self.verified_digest)
        self.values, self.gateway = self.prepare("baseline", bundle=self.bundle)

    def write_bundle(self, revision, registry):
        values = compile_registry(yaml.safe_load(registry.read_text(encoding="utf-8")))
        path = self.root / f"{revision}-bundle.json"

        def fake_prompt(name, *, version):
            return {
                "name": name, "version": version, "type": "text",
                "prompt": "synthetic instructions kept in the bundle", "config": {},
            }

        path.write_bytes(build_bundle(values, "research", get=fake_prompt))
        return path

    def write_binding(self, revision, digest, secret="existing-release"):
        binding = yaml.safe_load(FIXTURE.read_text(encoding="utf-8"))
        binding["runtimes"]["research"]["release"] = {"secret": secret, "sha256": digest}
        return self.write_yaml(revision, binding)

    def write_yaml(self, revision, value):
        path = self.root / f"{revision}.yaml"
        path.write_text(yaml.safe_dump(value), encoding="utf-8")
        return path

    def prepare(self, revision, registry=REGISTRY, evaluation="platform", bundle=None):
        gateway = self.root / f"{revision}-gateway.json"
        public = self.root / f"{revision}-values.json"
        command = [
            sys.executable, CHART / "prepare.py", registry,
            "--release", RELEASE, "--namespace", NAMESPACE,
            "--issuer", "https://issuer.example", "--audience", AUDIENCE,
            "--judge-model", "lab-small", "--judge-key-hash-file", self.key_file,
            "--gateway-output", gateway, "--evaluation", evaluation,
        ]
        if bundle is not None:
            command.extend(["--release-bundle", "research", bundle])
        public.write_bytes(invoke(*command))
        return public, gateway

    def render(self, values=None, binding=None, namespace=NAMESPACE):
        command = ["helm", "template", RELEASE, CHART, "--namespace", namespace]
        if values is not None:
            command.extend(["-f", binding or self.binding, "-f", values])
        return invoke(*command)

    def test_candidate_is_disabled_by_default(self):
        self.assertEqual(objects(self.render()), {})

    def test_private_config_and_existing_resources(self):
        data = objects(self.render(self.values))
        self.assertEqual(
            {kind for kind, _ in data},
            {"ConfigMap", "Deployment", "NetworkPolicy", "Service", "ServiceAccount"},
        )
        self.assertTrue(all(
            doc["spec"]["type"] == "ClusterIP" for (kind, _), doc in data.items() if kind == "Service"
        ))
        self.assertNotIn(self.judge_digest.encode(), self.values.read_bytes())
        self.assertNotIn(b"synthetic instructions", self.values.read_bytes())
        self.assertEqual(stat.S_IMODE(self.gateway.stat().st_mode), 0o600)
        gateway_bytes = self.gateway.read_bytes()
        gateway = json.loads(gateway_bytes)
        ports = {name: gateway["gateways"][name]["port"] for name in gateway["gateways"]}
        self.assertEqual(ports, {"workload-jwt": 8080, "scoring-key": 8082})
        self.assertEqual(gateway["gateways"]["workload-jwt"]["jwtAuth"]["audiences"], [AUDIENCE])
        self.assertEqual(gateway["gateways"]["scoring-key"]["apiKey"]["keys"][0]["keyHash"], self.judge_digest)
        self.assertEqual(
            gateway["config"]["tracing"]["otlpEndpoint"],
            "http://agent-platform-otel-internal.fixture-agents.svc.cluster.local:4317",
        )
        digest = hashlib.sha256(gateway_bytes).hexdigest()
        gateway_pod = data[("Deployment", "agent-platform-gateway")]["spec"]["template"]
        config, jwks, provider = gateway_pod["spec"]["volumes"]
        self.assertEqual(gateway_pod["metadata"]["annotations"]["agent-platform.io/config-sha256"], digest)
        self.assertEqual(config["secret"]["secretName"], f"agent-gateway-{digest[:40]}")
        self.assertEqual(jwks["configMap"]["name"], "fixture-jwks")
        self.assertEqual(provider["projected"]["sources"][0]["secret"], {
            "name": "fixture-provider", "items": [{"key": "api-key", "path": "fixture-provider/api-key"}],
        })
        collector = data[("Deployment", "agent-platform-otel")]["spec"]
        self.assertEqual(collector["strategy"]["type"], "Recreate")
        self.assertEqual(collector["template"]["spec"]["volumes"][1]["persistentVolumeClaim"], {
            "claimName": "existing-queue",
        })

        runtime = data[("Deployment", "research")]["spec"]["template"]["spec"]
        self.assertFalse(runtime["automountServiceAccountToken"])
        self.assertEqual(runtime["serviceAccountName"], "research")
        by_name = {volume["name"]: volume for volume in runtime["volumes"]}
        self.assertEqual(by_name["data"]["persistentVolumeClaim"]["claimName"], "existing-sessions")
        self.assertEqual(by_name["release"]["secret"]["secretName"], "existing-release")
        self.assertEqual(by_name["token"]["projected"]["sources"][0]["serviceAccountToken"]["audience"], AUDIENCE)
        container = runtime["containers"][0]
        release_mount = next(mount for mount in container["volumeMounts"] if mount["name"] == "release")
        self.assertTrue(release_mount["readOnly"])
        env = {entry["name"]: entry["value"] for entry in container["env"]}
        self.assertEqual(env["AGENT_RELEASE_SHA256"], self.verified_digest)

    def test_receivers_select_different_senders(self):
        data = objects(self.render(self.values))
        collectors = data[("NetworkPolicy", "agent-platform-otel")]["spec"]["ingress"]
        by_port = {rule["ports"][0]["port"]: rule["from"] for rule in collectors}
        self.assertEqual(len(by_port[4317]), 3)
        for port in (4317, 4318):
            self.assertNotIn({}, by_port[port])
        self.assertEqual(by_port[4318][0]["podSelector"]["matchLabels"]["agent-platform.io/trusted-otlp"], "true")
        self.assertEqual(by_port[4318][1]["podSelector"]["matchLabels"], {"app": "demo-final"})
        gateway = data[("NetworkPolicy", "agent-platform-gateway")]["spec"]["ingress"]
        self.assertEqual(gateway[1]["from"], [{
            "namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "fixture-scoring"}},
            "podSelector": {"matchLabels": {"app": "scorer"}},
        }])

    def test_network_peer_requires_pod_labels(self):
        binding = yaml.safe_load(self.binding.read_text(encoding="utf-8"))
        binding["collector"]["trustedSenders"][0]["matchLabels"] = {}
        path = self.write_yaml("bad-peer", binding)
        with self.assertRaisesRegex(RuntimeError, "network peer requires nonempty matchLabels"):
            self.render(self.values, binding=path)

    def test_config_sources_and_model_change_survive_rollback(self):
        before = self.render(self.values)
        self.assertEqual(before, self.render(self.values))
        baseline = objects(before)
        collector = next(doc for (kind, _), doc in baseline.items() if kind == "ConfigMap")
        for filename in ("collector.yaml", "evaluation.yaml"):
            self.assertEqual(collector["data"][filename], (PLATFORM / "telemetry" / filename).read_text())
        core = yaml.safe_load(collector["data"]["collector.yaml"])["service"]["pipelines"]
        self.assertEqual(core["traces/live"]["receivers"], ["otlp/internal", "otlp/trusted"])
        self.assertEqual(core["traces/archive"]["exporters"], ["awss3/raw"])
        evaluation = yaml.safe_load(collector["data"]["evaluation.yaml"])["service"]["pipelines"]
        self.assertEqual(evaluation["traces/eval"]["receivers"], ["otlp/trusted"])

        doc = yaml.safe_load(REGISTRY.read_text(encoding="utf-8"))
        second_model = deepcopy(doc["models"][0])
        second_model.update({"model": "lab-large", "upstreamModel": "fixture-large"})
        doc["models"].append(second_model)
        doc["callers"][1]["allowModels"].append("lab-large")
        updated_registry = self.write_yaml("unrelated-model", doc)
        changed_values, changed_gateway = self.prepare("changed", updated_registry, bundle=self.bundle)
        self.assertNotEqual(self.gateway.read_bytes(), changed_gateway.read_bytes())
        changed = objects(self.render(changed_values))
        self.assertEqual(set(baseline), set(changed))
        self.assertEqual(
            {key for key in baseline if baseline[key] != changed[key]},
            {("Deployment", "agent-platform-gateway")},
        )
        self.assertEqual(self.render(self.values), before)

    def test_rollback_restores_runtime_release_reference(self):
        before = self.render(self.values)
        doc = yaml.safe_load(REGISTRY.read_text(encoding="utf-8"))
        doc["agents"][0]["prompts"]["answer"] = "research/answer@4"
        registry = self.write_yaml("new-prompt", doc)
        bundle = self.write_bundle("new-prompt", registry)
        candidate_digest = bundle_digest(bundle.read_bytes())
        binding = self.write_binding("candidate", candidate_digest, secret="candidate-release")
        values, _ = self.prepare("candidate", registry, bundle=bundle)
        with self.assertRaisesRegex(RuntimeError, "release SHA-256 must match the prepared bundle"):
            self.render(values)
        updated = objects(self.render(values, binding=binding))
        runtime = updated[("Deployment", "research")]["spec"]["template"]["spec"]
        release = next(item for item in runtime["volumes"] if item["name"] == "release")
        self.assertEqual(release["secret"]["secretName"], "candidate-release")
        env = {item["name"]: item["value"] for item in runtime["containers"][0]["env"]}
        self.assertEqual(env["AGENT_RELEASE_SHA256"], candidate_digest)
        self.assertEqual(self.render(self.values), before)

    def test_prepare_rejects_missing_or_stale_release_bundle(self):
        with self.assertRaisesRegex(RuntimeError, "requires --release-bundle research PATH"):
            self.prepare("missing-bundle")
        fields = {
            "image": ("agents", "image", "registry.example/research@sha256:" + "e" * 64),
            "model": ("models", "upstreamModel", "fixture-upstream-v2"),
            "prompt": ("agents", "prompts", {"answer": "research/answer@4"}),
            "config": ("agents", "config", "research/config@2"),
            "tools": ("agents", "tools", []),
        }
        for revision, (catalog, key, value) in fields.items():
            with self.subTest(dependency=revision):
                doc = yaml.safe_load(REGISTRY.read_text(encoding="utf-8"))
                doc[catalog][0][key] = value
                registry = self.write_yaml(revision, doc)
                with self.assertRaisesRegex(RuntimeError, "release bundle does not match registry dependencies"):
                    self.prepare(revision, registry, bundle=self.bundle)
                self.assertFalse((self.root / f"{revision}-gateway.json").exists())

    def test_default_service_account_is_rejected_by_prepare_and_helm(self):
        doc = yaml.safe_load(REGISTRY.read_text(encoding="utf-8"))
        doc["agents"][0]["serviceAccount"] = "default"
        registry = self.write_yaml("default-sa", doc)
        with self.assertRaisesRegex(RuntimeError, "requires a dedicated Service Account"):
            self.prepare("default-sa", registry, bundle=self.bundle)
        values = json.loads(self.values.read_bytes())
        values["generated"]["workloads"]["research"]["serviceAccount"] = "default"
        with self.assertRaisesRegex(RuntimeError, "requires a dedicated Service Account"):
            self.render(self.write_yaml("default-sa-values", values))

    def test_rejects_boolean_strings(self):
        for field in ("enabled", "collector.liveInsecure", "runtimes.research.trustedTelemetry"):
            for value in ("false", "true", 1):
                with self.subTest(field=field, value=value):
                    binding = yaml.safe_load(self.binding.read_text(encoding="utf-8"))
                    *parents, key = field.split(".")
                    parent = binding
                    for name in parents:
                        parent = parent[name]
                    parent[key] = value
                    escaped = field.replace(".", r"\.")
                    with self.assertRaisesRegex(RuntimeError, rf"{escaped} must be a boolean"):
                        self.render(self.values, binding=self.write_yaml("invalid-bool", binding))

    def test_compatibility_overlay_and_missing_bindings(self):
        compat, _ = self.prepare("compat", evaluation="compat", bundle=self.bundle)
        collector = next(
            doc for (kind, _), doc in objects(self.render(compat)).items() if kind == "ConfigMap"
        )
        self.assertEqual(
            collector["data"]["evaluation.yaml"],
            (PLATFORM / "telemetry" / "evaluation-compat.yaml").read_text(),
        )
        with self.assertRaisesRegex(RuntimeError, "must target this Helm release and namespace"):
            self.render(self.values, namespace="other-fixture")
        binding = yaml.safe_load(self.binding.read_text(encoding="utf-8"))
        binding["runtimes"]["research"].pop("release")
        missing_pin = self.write_yaml("missing", binding)
        with self.assertRaisesRegex(RuntimeError, "requires a pinned release"):
            self.render(self.values, binding=missing_pin)


if __name__ == "__main__":
    unittest.main()
