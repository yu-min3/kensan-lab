# node-recovery

Power-cycles a frozen target node through its Tapo plug. Targets are listed in `configmap.yaml` (now m4neo and sense). Starts in dry run (`DRY_RUN=true` in `deployment.yaml`).

| File | Content |
|---|---|
| `namespace.yaml` | `node-recovery`, PSA restricted, no mesh |
| `rbac.yaml` | get / list / watch / patch on nodes, create events in `default` |
| `networkpolicy.yaml` | No ingress; egress to API server, node 10250/22, the target plugs, DNS |
| `external-secret.yaml` | Tapo account (`secret/node-recovery/tapo`) and GHCR pull secret |
| `configmap.yaml` | Target nodes with plug IP and MAC, limits |
| `deployment.yaml` | 1 replica, no pinning, 30 s not-ready tolerations |

Design: [docs/architecture/node-recovery.md](https://github.com/yu-min3/kensan-lab/blob/main/docs/architecture/node-recovery.md). Maintenance: [docs/runbooks/node-maintenance.md](https://github.com/yu-min3/kensan-lab/blob/main/docs/runbooks/node-maintenance.md).
