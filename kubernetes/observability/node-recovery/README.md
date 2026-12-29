# node-recovery

Power-cycles a frozen m4neo / sense through its Tapo plug. Starts in dry run (`DRY_RUN=true` in `deployment.yaml`).

| File | Content |
|---|---|
| `namespace.yaml` | `node-recovery`, PSA restricted, no mesh |
| `rbac.yaml` | get / patch on the two nodes, create events in `default` |
| `networkpolicy.yaml` | No ingress; egress to API server, node 10250/22, the two plugs, DNS |
| `external-secret.yaml` | Tapo account (`secret/node-recovery/tapo`) and GHCR pull secret |
| `configmap.yaml` | Targets, plug IP and MAC, limits |
| `deployment.yaml` | 1 replica, no pinning, 30 s not-ready tolerations |

Design: [docs/architecture/node-recovery.md](https://github.com/yu-min3/kensan-lab/blob/main/docs/architecture/node-recovery.md). Maintenance: [docs/runbooks/node-maintenance.md](https://github.com/yu-min3/kensan-lab/blob/main/docs/runbooks/node-maintenance.md).
