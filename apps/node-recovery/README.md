# node-recovery

Power-cycles a frozen target node through its Tapo plug. Targets come from the ConfigMap. Design and decision rules: [docs/architecture/node-recovery.md](../../docs/architecture/node-recovery.md). Manifests: [kubernetes/observability/node-recovery](../../kubernetes/observability/node-recovery).

```sh
make test                      # ruff + pytest (no cluster, no plug)
make login && make k8s-build TAG=v0.1.0   # amd64 + arm64 image to GHCR
```

| File | Role |
|---|---|
| `node_recovery/decide.py` | Pure decision: skip or power-cycle |
| `node_recovery/kube.py` | Minimal API client: node status, annotation lock, Events |
| `node_recovery/power.py` | Tapo P110M control with MAC check (from the workspace `tapo-control.py`) |
| `node_recovery/main.py` | 30 s loop, dry run, interrupted-cycle restore |
