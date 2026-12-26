# Node Host Configuration

Settings that live on each node's OS, outside anything Argo CD can reach. This page is the source of truth for them: the values are listed here, [`scripts/node/configure-host.sh`](https://github.com/yu-min3/kensan-lab/blob/main/scripts/node/configure-host.sh) applies them, and an alert fires when a node drifts.

Nothing reconciles these files continuously. Apply them by hand when a node joins or the values change.

## Values

| Node | Wired IP (`--node-ip`) | Wi-Fi interface |
|---|---|---|
| master | 192.168.0.107 | wlan0 |
| worker1 | 192.168.0.108 | wlan0 |
| worker2 | 192.168.0.109 | wlan0 |
| m4neo | 192.168.0.110 | wlp3s0 |
| sense | 192.168.0.113 | — |

The IPs themselves are static in each node's netplan. The router's DHCP pool must stay outside `192.168.0.100–149`, where node IPs live.

## What the script sets

### kubelet node IP

`--node-ip=<wired IP>` in `KUBELET_EXTRA_ARGS` of `/etc/default/kubelet`. kubeadm never rewrites this file ([kubeadm kubelet integration](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/kubelet-integration/)). Other flags in it, such as sense's reserved resources, are kept.

Without the flag, kubelet reports the IP of the interface that holds the default route. When a wired link dropped, a node's InternalIP switched to its Wi-Fi address while Cilium kept the old one, and traffic to its pods broke.

### No API server over Wi-Fi

A systemd unit `kensan-wifi-apiserver-guard` loads an own nftables table that rejects TCP 6443 leaving the Wi-Fi interface. It is loaded before kubelet and never flushes the ruleset, so Cilium's and kubelet's rules are untouched.

If the wired link drops, kubelet can no longer reach the API server, the node goes NotReady, and its pods are rescheduled within minutes. ssh and monitoring over Wi-Fi keep working. Without the guard the node stays Ready over Wi-Fi while its pods are unreachable, so nothing fails over.

## Applying

Run on one node at a time, worker nodes first and master last. Restarting kubelet does not stop running pods.

```sh
# Show what would change
scripts/node/configure-host.sh --node-ip 192.168.0.110 --wifi-if wlp3s0 --check
# Apply
sudo scripts/node/configure-host.sh --node-ip 192.168.0.110 --wifi-if wlp3s0
```

On sense, or on a node without a Wi-Fi interface, omit `--wifi-if`.

The script refuses to run if the IP is not on this machine or sits on the Wi-Fi interface.

## Verification

```sh
kubectl get nodes -o wide          # INTERNAL-IP is the wired IP, STATUS Ready
```

On the node:

```sh
sudo nft list table inet kensan_wifi_guard
systemctl is-enabled kensan-wifi-apiserver-guard
```

The `NodeInternalIPNotWired` alert (`kubernetes/observability/prometheus/resources/node-ip-alerts.yaml`) fires when a node's InternalIP leaves `192.168.0.100–149`.

## Rolling back

```sh
sudo systemctl disable --now kensan-wifi-apiserver-guard
sudo sed -i 's/ *--node-ip=[^ "]*//' /etc/default/kubelet
sudo systemctl restart kubelet
```
