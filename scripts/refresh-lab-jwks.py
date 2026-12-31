"""Read the cluster's public discovery document from stdin and update the router."""
import hashlib
import json
from pathlib import Path
import sys

import yaml

root = Path(__file__).resolve().parents[1] / "kubernetes/llmops/agentgateway"
keys = json.load(sys.stdin)["keys"]
if not keys or any(set(k) - {"kty", "use", "kid", "alg", "n", "e"} or
                   k.get("kty") != "RSA" or not all(k.get(x) for x in ("n", "e", "kid"))
                   for k in keys):
    sys.exit("Expected only public RSA verification keys")
data = json.dumps({"keys": sorted(keys, key=lambda k: k["kid"])}, sort_keys=True)
name = "lab-sa-jwks-" + hashlib.sha256(data.encode()).hexdigest()[:12]
config = {"apiVersion": "v1", "kind": "ConfigMap",
          "metadata": {"name": name, "namespace": "ai-gateway-lab",
                       "annotations": {"argocd.argoproj.io/sync-wave": "-1"}},
          "immutable": True, "data": {"jwks.json": data}}
router = root / "ai-router.yaml"
text = router.read_text()
volumes = next(yaml.safe_load_all(text))["spec"]["template"]["spec"]["volumes"]
old = next(v for v in volumes if v["name"] == "issuer")["configMap"]["name"]
if not old.startswith("lab-sa-jwks") or text.count("name: " + old) != 1:
    sys.exit("Unexpected issuer volume")
(root / "sa-jwks.yaml").write_text(yaml.safe_dump(config, sort_keys=False))
router.write_text(text.replace("name: " + old, "name: " + name))
