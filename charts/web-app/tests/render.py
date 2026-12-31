"""Exercise the public values contract, without a Kubernetes connection."""
from pathlib import Path
import subprocess
import unittest

import yaml

CHART = Path(__file__).resolve().parents[1]


def render(**overrides):
    values = {"image": {"repository": "example.invalid/demo", "tag": "v1"}, **overrides}
    raw = subprocess.check_output(
        ["helm", "template", "app-demo", str(CHART), "-n", "app-demo", "-f", "-"],
        text=True, input=yaml.safe_dump(values), stderr=subprocess.PIPE,
    )
    objects = {}
    for doc in yaml.safe_load_all(raw):
        if doc:
            objects.setdefault(doc["kind"], []).append(doc)
    return objects


def pod(objects):
    return objects["Deployment"][0]["spec"]["template"]["spec"]


def net(objects):
    return objects["NetworkPolicy"][0]["spec"]


class Contract(unittest.TestCase):
    def test_private(self):
        for connects in ({}, {"web": False, "agentgateway": False}):
            result = render(connects=connects)
            self.assertNotIn("HTTPRoute", result)
            self.assertEqual(net(result)["egress"], [])
            self.assertFalse(pod(result)["automountServiceAccountToken"])
            self.assertNotIn("CronJob", result)

    def test_public_web(self):
        result = render(connects={"web": True})
        web, dns = net(result)["egress"]
        self.assertEqual(web["ports"], [{"port": 443, "protocol": "TCP"}])
        self.assertTrue({"10.0.0.0/8", "192.168.0.0/16", "169.254.0.0/16"}.issubset(
            web["to"][0]["ipBlock"]["except"]))
        self.assertEqual({p["port"] for p in dns["ports"]}, {53})
        self.assertNotIn("HTTPRoute", result)

    def test_gateway(self):
        result = render(team="demo", expose={"hosts": ["demo"]},
                        connects={"agentgateway": True}, telemetry="llmops", metrics=True)
        self.assertEqual(len(result["HTTPRoute"]), 2)
        self.assertIn("ServiceMonitor", result)
        self.assertEqual(len(net(result)["ingress"][0]["from"]), 2)
        self.assertEqual([r["ports"][0]["port"] for r in net(result)["egress"]], [8080, 4318, 53])
        spec = pod(result)
        self.assertIn("serviceAccountToken", spec["volumes"][0]["projected"]["sources"][0])
        self.assertIn("trace-archive", spec["containers"][0]["env"][0]["value"])
        self.assertIn("Prune=false", result["Namespace"][0]["metadata"]["annotations"].values())

    def test_volume(self):
        result = render(storage={"name": "workspace", "volumeName": "bound-pv", "size": "10Gi",
                                 "path": "/data", "shared": True})
        pvc = result["PersistentVolumeClaim"][0]
        self.assertNotIn("strategy", result["Deployment"][0]["spec"])
        self.assertEqual(pvc["metadata"]["name"], "workspace")
        self.assertEqual(pvc["spec"]["volumeName"], "bound-pv")
        self.assertEqual(pvc["spec"]["accessModes"], ["ReadWriteMany"])
        self.assertTrue({"Prune=false", "keep"}.issubset(pvc["metadata"]["annotations"].values()))
        self.assertEqual(pod(result)["volumes"][0]["persistentVolumeClaim"]["claimName"], "workspace")
        reader = render(storage={"claim": "workspace", "path": "/data", "readOnly": True})
        self.assertNotIn("PersistentVolumeClaim", reader)
        self.assertTrue(pod(reader)["containers"][0]["volumeMounts"][0]["readOnly"])

    def test_canary(self):
        result = render(storage={"size": "1Gi", "path": "/data"}, advanced={"openIngress": True})
        self.assertEqual(net(result)["policyTypes"], ["Egress"])
        self.assertEqual(net(result)["egress"], [])

    def test_single_writer_rollout(self):
        volume = {"size": "1Gi", "name": "data", "path": "/data"}
        result = render(storage=volume)
        deploy = result["Deployment"][0]
        self.assertEqual(deploy["spec"]["strategy"], {"type": "Recreate"})
        key = "argocd.argoproj.io/sync-options"
        self.assertEqual(deploy["metadata"]["annotations"][key], "ServerSideApply=false")
        with self.assertRaises(subprocess.CalledProcessError):
            render(storage=volume, replicas=2)
        for storage in ({}, {**volume, "shared": True}, {"claim": "data", "path": "/data"}):
            other = render(storage=storage)["Deployment"][0]
            self.assertNotIn(key, other["metadata"]["annotations"])
            self.assertNotIn("strategy", other["spec"])

    def test_gateway_without_legacy_credentials(self):
        result = render(connects={"agentgateway": True})
        self.assertNotIn("ConfigMap", result)
        self.assertNotIn("ExternalSecret", result)
        self.assertEqual([v["name"] for v in pod(result)["volumes"]], ["identity"])

    def test_rejected(self):
        for values in [
            {"connects": {"agent-runtime": {"envPrefix": "DEMO_AGENT_"}}},
            {"jobs": {}}, {"networkPolicy": {}}, {"platform": {}}, {"advanced": {"sidecars": []}},
            {"storage": {"size": "1Gi", "path": "/data", "shared": True}},
            {"connects": {"web": "false"}}, {"connects": {"hosts": ["example.org"]}},
            {"storage": {"claim": "demo", "size": "1Gi", "path": "/data"}},
            {"expose": {"hosts": ["unknown.example.org"]}},
            {"advanced": {"openIngress": True}, "metrics": True},
            {"env": {"OTEL_EXPORTER_OTLP_ENDPOINT": "override"}},
        ]:
            with self.subTest(values=values), self.assertRaises(subprocess.CalledProcessError):
                render(**values)


if __name__ == "__main__":
    unittest.main()
