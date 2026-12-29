# Resilience

Parts that bring the cluster back after a failure, as opposed to the parts that notice it (`observability/`).

| dir | role |
|---|---|
| `node-recovery/` | Power-cycles a frozen target node through its Tapo plug ([design](https://github.com/yu-min3/kensan-lab/blob/main/docs/architecture/node-recovery.md)). Code in [apps/node-recovery](https://github.com/yu-min3/kensan-lab/tree/main/apps/node-recovery) |

A descheduler to move pods back onto a recovered node is planned here as well.

Each component is plain manifests (Pattern B) with its own namespace and its own Application under `argocd/applications/resilience/`.
