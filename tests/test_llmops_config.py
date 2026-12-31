"""Check the inputs Argo CD can restore for the lab Deployments."""
from pathlib import Path
import unittest

import yaml


ROOT = Path(__file__).resolve().parents[1] / "kubernetes/llmops/agentgateway"
# Existing provider credentials are provisioned separately from configuration.
CREDENTIALS = {"openai-model-api", "trace-store-admin", "trace-store-writer", "lf-export"}


def references(node):
    if isinstance(node, list):
        for item in node:
            yield from references(item)
    elif isinstance(node, dict):
        for key, value in node.items():
            if key == "imagePullSecrets":
                for ref in value:
                    yield "Secret", ref["name"]
            elif key in ("configMap", "configMapRef", "configMapKeyRef"):
                yield "ConfigMap", value["name"]
            elif key in ("secret", "secretRef", "secretKeyRef"):
                yield "Secret", value.get("secretName") or value["name"]
            else:
                yield from references(value)


class LabConfig(unittest.TestCase):
    def test_deployments_have_declared_inputs(self):
        declared = set()
        deployments = []
        for path in ROOT.glob("*.yaml"):
            for obj in yaml.safe_load_all(path.read_text()):
                if not obj:
                    continue
                kind, meta = obj["kind"], obj["metadata"]
                if kind == "Deployment":
                    deployments.append(obj)
                if kind in ("ConfigMap", "SealedSecret", "ExternalSecret"):
                    name = meta["name"]
                    if kind == "ExternalSecret":
                        name = obj["spec"].get("target", {}).get("name", name)
                    declared.add((meta["namespace"], "ConfigMap" if kind == "ConfigMap" else "Secret", name))

        self.assertTrue(deployments)
        for dep in deployments:
            meta = dep["metadata"]
            for kind, name in references(dep["spec"]["template"]["spec"]):
                if kind == "Secret" and name in CREDENTIALS:
                    continue
                with self.subTest(deployment=meta["name"], kind=kind, name=name):
                    self.assertIn((meta["namespace"], kind, name), declared)
