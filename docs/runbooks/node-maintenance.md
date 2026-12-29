# Node maintenance

[node-recovery](../architecture/node-recovery.md) power-cycles a target node after 5 minutes `NotReady`. Before planned work on a target node, cordon it so node-recovery leaves it alone.

## One node

```sh
kubectl cordon node-a        # or: kubectl drain node-a --ignore-daemonsets --delete-emptydir-data
# ... maintenance, reboots, power off by hand ...
kubectl uncordon node-a
```

`kubectl get nodes` shows `SchedulingDisabled` while the node is cordoned, so a forgotten cordon stays visible.

Cordon before switching a plug off by hand as well. Otherwise node-recovery switches it back on after 5 minutes.

## Everything

| Duration | Stop | Resume |
|---|---|---|
| Minutes | `kubectl -n node-recovery scale deploy node-recovery --replicas=0` | Argo CD self-heal puts it back to 1 |
| Longer | Set `replicas: 0` in Git | Revert in Git |

## Check what it decided

```sh
kubectl -n node-recovery logs deploy/node-recovery --tail=20
kubectl get node node-a -o jsonpath='{.metadata.annotations.node-recovery\.kensan-lab/cycles}'
```

To clear the 24-hour limit after a person has fixed the node, remove the annotation:

```sh
kubectl annotate node node-a node-recovery.kensan-lab/cycles-
```

## Add a target node

1. Bind its Tapo plug to a fixed IP (DHCP reservation) and note the plug's MAC.
2. Add an entry to [configmap.yaml](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/observability/node-recovery/configmap.yaml): node name, the node's wired IP, the plug's IP and MAC.
3. Add the plug IP to the `toCIDR` list in [networkpolicy.yaml](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/observability/node-recovery/networkpolicy.yaml).
4. The plug must belong to the same Tapo account as the others (`secret/node-recovery/tapo`).
