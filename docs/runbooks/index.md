# Runbooks

Operational runbooks for recurring tasks and known failure modes on the kensan-lab cluster. Each runbook is a step-by-step procedure you can follow under pressure — what to check, what to run, and how to confirm recovery.

## Index

| Runbook | What it covers |
|---|---|
| [Vault Raft auto-join](vault-raft-join.md) | Rejoining a Vault HA Raft peer after a node restart |
| [Vault storage migration (local-path → Longhorn)](vault-storage-migration-longhorn.md) | Migrating Vault's raft storage to Longhorn one member at a time |
| [VCO drift after Vault rebuild](vco-vault-state-drift.md) | Re-applying VCO-managed Vault objects lost in a rebuild |
| [Cilium WiFi stability](cilium-wifi-stability.md) | Keeping Cilium healthy on WiFi-attached nodes |
| [Cilium update strategy](cilium-update-strategy.md) | Safely upgrading Cilium without dropping the cluster network |
| [Longhorn restore test](longhorn-restore-test.md) | Verifying Longhorn backups by restoring a volume |
| [Node maintenance](node-maintenance.md) | Cordoning m4neo or sense so node-recovery does not power-cycle it during planned work |
| [Removing kube-proxy](remove-kube-proxy.md) | Deleting the kubeadm-installed kube-proxy that runs alongside Cilium's replacement |
| [Adding a Longhorn disk](longhorn-add-disk.md) | Registering a second disk (sense HDD) so volumes can keep a copy outside m4neo |
| [ArgoCD repo-server tuning](argocd-repo-server-tuning.md) | Tuning the Argo CD repo-server for large repos |
