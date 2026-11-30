#!/usr/bin/env python3
"""Inspect a bound CSI claim, generate a one-claim migration Job, or verify its replicas."""
import argparse
import json
import subprocess

NS = "longhorn-system"


def get(resource, name=None, namespace=None, selector=None):
    cmd = ["kubectl", "get", resource]
    if namespace:
        cmd.extend(["-n", namespace])
    if name:
        cmd.append(name)
    if selector:
        cmd.extend(["-l", selector])
    return json.loads(subprocess.check_output([*cmd, "-o", "json"]))


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def objects(vol):
    name = vol["metadata"]["name"]
    account = f"replicate-{name}"
    meta = {"name": account, "namespace": NS}
    uid = vol["metadata"]["uid"]
    ops = [
        {"op": "test", "path": path, "value": value}
        for path, value in [
            ("/metadata/uid", uid), ("/spec/numberOfReplicas", 1),
            ("/status/state", "attached"), ("/status/robustness", "healthy"),
            ("/status/kubernetesStatus/pvStatus", "Bound"),
            ("/status/kubernetesStatus/pvcName", vol["status"]["kubernetesStatus"]["pvcName"]),
            ("/status/kubernetesStatus/namespace", vol["status"]["kubernetesStatus"]["namespace"]),
        ]
    ]
    ops.extend([
        {"op": "add", "path": "/spec/replicaSoftAntiAffinity", "value": "disabled"},
        {"op": "replace", "path": "/spec/numberOfReplicas", "value": 2},
    ])
    rbac = "rbac.authorization.k8s.io"
    yield {"apiVersion": "v1", "kind": "ServiceAccount", "metadata": meta}
    yield {"apiVersion": rbac + "/v1", "kind": "Role", "metadata": meta, "rules": [{
        "apiGroups": ["longhorn.io"], "resources": ["volumes"], "resourceNames": [name],
        "verbs": ["get", "patch"]}]}
    yield {"apiVersion": rbac + "/v1", "kind": "RoleBinding", "metadata": meta,
           "subjects": [{"kind": "ServiceAccount", "name": account, "namespace": NS}],
           "roleRef": {"apiGroup": rbac, "kind": "Role", "name": account}}
    pod = {"serviceAccountName": account, "restartPolicy": "Never",
           "securityContext": {"runAsNonRoot": True, "runAsUser": 65532,
                               "seccompProfile": {"type": "RuntimeDefault"}},
           "containers": [{"name": "patch", "image": "registry.k8s.io/kubectl:v1.33.8",
                           "command": ["kubectl"], "args": ["-n", NS, "patch", "volumes.longhorn.io",
                           name, "--type=json", "-p", json.dumps(ops)],
                           "securityContext": {"allowPrivilegeEscalation": False,
                                               "capabilities": {"drop": ["ALL"]}}}]}
    yield {"apiVersion": "batch/v1", "kind": "Job",
           "metadata": {**meta, "annotations": {"argocd.argoproj.io/sync-wave": "1"}},
           "spec": {"backoffLimit": 0, "activeDeadlineSeconds": 90, "template": {"spec": pod}}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["inspect", "render", "verify"])
    parser.add_argument("namespace")
    parser.add_argument("claim")
    args = parser.parse_args()
    pvc = get("pvc", args.claim, args.namespace)
    require(pvc["status"]["phase"] == "Bound", "PVC is not bound")
    pv = get("pv", pvc["spec"]["volumeName"])
    csi = pv["spec"].get("csi", {})
    require(csi.get("driver") == "driver.longhorn.io" and
            pv["spec"]["claimRef"]["uid"] == pvc["metadata"]["uid"], "wrong PV or driver")
    name = csi["volumeHandle"]
    vol = get("volumes.longhorn.io", name, NS)
    status = vol["status"]
    ref = status["kubernetesStatus"]
    require((ref["namespace"], ref["pvcName"], ref["pvName"]) ==
            (args.namespace, args.claim, pv["metadata"]["name"]), "claim reference mismatch")
    selector = f"longhornvolume={name}"
    engines = get("engines.longhorn.io", namespace=NS, selector=selector)["items"]
    active = [e for e in engines if e["status"]["currentState"] == "running" and e["spec"]["active"]]
    modes = (active[0]["status"].get("replicaModeMap") or {}) if len(active) == 1 else {}
    reps = get("replicas.longhorn.io", namespace=NS, selector=selector)["items"]
    copies = {r["metadata"]["name"]: [r["spec"]["nodeID"], r["spec"]["diskPath"]] for r in reps
              if modes.get(r["metadata"]["name"]) == "RW" and r["status"]["currentState"] == "running"}
    count = vol["spec"]["numberOfReplicas"]
    if args.action == "inspect":
        print(json.dumps({"volume": name, "state": status["state"], "health": status["robustness"],
                          "desired": count, "activeEngines": len(active), "connectedCopies": copies}, indent=2))
        return
    require(len(active) == 1, "expected one running active engine")
    require(status["state"] == "attached" and status["robustness"] == "healthy", "volume not healthy")
    hosts = {host for host, _ in copies.values()}
    if args.action == "verify":
        require(count == len(copies) == len(modes) == 2 and hosts == {"sense", "m4neo"}
                and ["sense", "/data/longhorn"] in copies.values(), "second physical copy not ready")
        print("Two connected RW replicas verified on m4neo and sense.")
        return
    require(count == len(copies) == len(modes) == 1 and hosts == {"m4neo"}, "unexpected source copies")
    peer = get("nodes.longhorn.io", "sense", NS)
    require(peer["spec"]["allowScheduling"] and not peer["spec"]["evictionRequested"], "sense unavailable")
    for key, disk in peer["spec"]["disks"].items():
        ds = peer["status"]["diskStatus"].get(key, {})
        good = {c["type"] for c in ds.get("conditions", []) if c["status"] == "True"}
        if (disk["path"] == "/data/longhorn" and disk["allowScheduling"] and not disk["evictionRequested"]
                and {"Ready", "Schedulable"} <= good and ds["storageAvailable"] >= int(vol["spec"]["size"])):
            break
    else:
        raise SystemExit("sense dedicated disk missing, unschedulable or short of space")
    print("\n---\n".join(json.dumps(obj, indent=2) for obj in objects(vol)))


if __name__ == "__main__":
    main()
