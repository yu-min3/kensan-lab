# Node maintenance

[node-recovery](../architecture/node-recovery.md) power-cycles m4neo or sense after 5 minutes `NotReady`. Before planned work on either node, cordon it so node-recovery leaves it alone.

## One node

```sh
kubectl cordon m4neo        # or: kubectl drain m4neo --ignore-daemonsets --delete-emptydir-data
# ... maintenance, reboots, power off by hand ...
kubectl uncordon m4neo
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
kubectl get node m4neo -o jsonpath='{.metadata.annotations.node-recovery\.kensan-lab/cycles}'
```

To clear the 24-hour limit after a person has fixed the node, remove the annotation:

```sh
kubectl annotate node m4neo node-recovery.kensan-lab/cycles-
```
