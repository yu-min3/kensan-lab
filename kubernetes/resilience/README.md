# Resilience

Parts that bring the cluster back after a failure, as opposed to the parts that notice it (`observability/`).

| dir | role |
|---|---|
| `descheduler/` | Once a night, moves pods off nodes whose CPU/memory requests are well above the cluster average, so a recovered node fills up again ([design](https://github.com/yu-min3/kensan-lab/blob/main/docs/architecture/node-recovery.md#moving-pods-back)) |
| `node-recovery/` | Power-cycles a frozen target node through its Tapo plug ([design](https://github.com/yu-min3/kensan-lab/blob/main/docs/architecture/node-recovery.md)). Code in [apps/node-recovery](https://github.com/yu-min3/kensan-lab/tree/main/apps/node-recovery) |

Each component has its own namespace and its own Application under `argocd/applications/resilience/`: `node-recovery/` is plain manifests (Pattern B), `descheduler/` is the upstream chart plus `values.yaml` (Pattern A).
