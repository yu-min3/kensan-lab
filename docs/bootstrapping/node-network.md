# Node Network: Wired Only

Every node talks to the cluster over its wired LAN only. Wi-Fi is not configured on any node.

This lives in each node's netplan, outside anything Argo CD can reach. Nothing reconciles it, so configure it by hand when a node joins.

| Node | Wired interface | Wired IP |
|---|---|---|
| master | eth0 | 192.168.0.107 |
| worker1 | eth0 | 192.168.0.108 |
| worker2 | eth0 | 192.168.0.109 |
| m4neo | eno1 | 192.168.0.110 |
| sense | enp2s0 | 192.168.0.113 |

The IPs are static in netplan. The router's DHCP pool must stay outside `192.168.0.100–149`, where node IPs live.

## Why no Wi-Fi

From 2026-05 the Pis and m4neo ran wired with Wi-Fi as a fallback route (route metric 100 wired, 600 Wi-Fi). A LAN-cable test in 2026-12 showed that the fallback stops failover:

1. The wired link of a node goes down.
2. kubelet keeps reaching the API server over Wi-Fi, so the node stays `Ready`.
3. Other nodes still reach its pods at the wired IP, which no longer answers.
4. Kubernetes sees a healthy node and never moves the pods.

A node that is fully down recovers in minutes. A node that is half up does not recover at all. Without Wi-Fi, a lost wired link makes the node `NotReady`, and its pods move to other nodes.

| Option | Result |
|---|---|
| Keep Wi-Fi, block the API server port on it with nftables, pin kubelet's `--node-ip` | Rejected. Fails over too, but adds a script, a systemd unit and a firewall table on every node |
| **Remove Wi-Fi from the nodes** | Adopted. Nothing to maintain |

What this gives up:

- No ssh into a node whose wired link is down. Check it on site, or power-cycle it.
- The power-recovery helper can no longer tell a frozen node from a cut cable. Power-cycling after a cut cable does not fix it, but does no harm.

Machines that use Wi-Fi themselves, such as a laptop, are not affected. The router bridges Wi-Fi and the wired LAN, so they reach the nodes' wired IPs.

## Removing Wi-Fi from a node

Run on one node at a time.

```sh
grep -l 'wifis:' /etc/netplan/*.yaml    # find the file
sudo cp /etc/netplan/<file> /root/      # keep a copy for rollback
sudoedit /etc/netplan/<file>            # delete the whole wifis: block
sudo netplan generate                   # must print nothing
sudo netplan apply
```

If the file is `50-cloud-init.yaml` (Raspberry Pi images), stop cloud-init from writing it again:

```sh
echo 'network: {config: disabled}' | sudo tee /etc/cloud/cloud.cfg.d/99-disable-network-config.cfg
```

## Verification

On the node:

```sh
ip -4 addr show | grep -E 'wlan|wlp'    # prints nothing
```

From another machine:

```sh
kubectl get nodes -o wide               # STATUS Ready, INTERNAL-IP is the wired IP
```

## Rolling back

Copy the file back from `/root/` and run `sudo netplan apply`.
