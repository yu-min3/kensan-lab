# Removing kube-proxy

One-time procedure to remove the kube-proxy that `kubeadm init` installed. Cilium has run with `kubeProxyReplacement: true` since the cluster was built, but the kube-proxy DaemonSet and ConfigMap were never deleted, so both have been programming Services on every node.

kube-proxy is a kubeadm addon, not an Argo CD Application. Git keeps two things for it:

- New clusters skip the addon: `kubeadm init --skip-phases=addon/kube-proxy` ([bootstrapping](../bootstrapping/index.md#prerequisites)).
- The `KubeProxyPresent` alert (`kubernetes/observability/prometheus/resources/kube-proxy-alerts.yaml`) fires if the DaemonSet comes back.

Deleting the `kube-proxy` ConfigMap also keeps `kubeadm upgrade` from reinstalling the addon ([Cilium docs](https://docs.cilium.io/en/stable/network/kubernetes/kubeproxy-free/)). The `kubeadm-config` ConfigMap is not changed.

## Prerequisites

- Cilium is `Synced/Healthy` in Argo CD
- Run it in a quiet hour. Removing kube-proxy can drop connections that are open at that moment.

## Procedure

### 1. Confirm Cilium handles Services

```sh
kubectl -n kube-system exec ds/cilium -c cilium-agent -- cilium-dbg status | grep KubeProxyReplacement
```

It must print `KubeProxyReplacement: True`. Stop otherwise.

### 2. Save the current objects

```sh
kubectl -n kube-system get ds kube-proxy -o yaml > kube-proxy-ds.yaml
kubectl -n kube-system get cm kube-proxy -o yaml > kube-proxy-cm.yaml
```

To roll back, `kubectl apply -f` both files.

### 3. Delete the DaemonSet and ConfigMap

```sh
kubectl -n kube-system delete ds kube-proxy
kubectl -n kube-system delete cm kube-proxy
```

### 4. Remove kube-proxy's iptables rules (on every node, as root)

```sh
sudo sh -c 'iptables-save | grep -v KUBE | iptables-restore'
sudo iptables-save | grep -c KUBE-SVC
```

The count must be `0`. Chains that kubelet owns, such as `KUBE-KUBELET-CANARY`, are removed too; kubelet recreates them on its own.

## Verification

```sh
kubectl -n kube-system get ds kube-proxy        # NotFound
kubectl get --raw /readyz                       # ok
```

Open a few apps through the Gateway and confirm they answer. `KubeProxyPresent` must not be firing.
