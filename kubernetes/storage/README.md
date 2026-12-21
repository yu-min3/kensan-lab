# Storage: one engine, data that survives mistakes

Persistent storage for the whole cluster — built around one idea: **run a single storage engine, and make every layer assume that humans (and GitOps pruning) will eventually make a mistake.**

**Design thesis:** **Longhorn is the only PV provisioner** (`local-path` was fully retired in 2026-07). Data safety is defense-in-depth rather than trust in any one mechanism: `Retain` reclaim so a deleted PVC never destroys a volume, `Prune=false` on every stateful resource so a Git mishap never cascades into data loss, and scheduled off-cluster backups to Cloudflare R2 so even a dead cluster isn't a dead dataset. **microSD nodes serve compute, not data** — replicas live only on real disks.

**What you'll find here:** how one StorageClass default plus one hardened exception cover every workload, how backup tiers are auto-applied to every volume with zero per-app wiring, and where the prune-protection lessons came from — patterns to steal for any homelab where the data matters more than the cluster.

## Components

| dir | role | StorageClass |
|---|---|---|
| `longhorn/` | Longhorn — replicated block storage, R2 backup target, snapshot/backup RecurringJobs, StorageClasses | `longhorn` (default) / `longhorn-no-backup` |

## Data path and backup tiers

```mermaid
%%{init: {"flowchart": {"htmlLabels": true}} }%%
flowchart LR
    PVC["PVC (any app)"] --> SC["SC: longhorn (default)<br/>replica ×2 m4neo + sense ｜ Retain"]

    SC --> DISK["Longhorn disks — m4neo NVMe<br/>+ sense HDD"]

    DISK -->|"all volumes auto-join<br/>the 'default' group"| RJ["RecurringJobs<br/>snapshot-daily ×14<br/>backup-weekly ×8 / backup-monthly ×12"]
    RJ -->|weekly / monthly| R2["Cloudflare R2<br/>(off-cluster backup)"]

    classDef default fill:#26221D,stroke:#4A4232,color:#FCFAF6
    classDef sc fill:#075985,stroke:#38BDF8,color:#FCFAF6
    classDef disk fill:#2F6B45,stroke:#7AC99A,color:#FCFAF6
    classDef backup fill:#8A4B12,stroke:#FDBA74,color:#FCFAF6
    class SC sc
    class DISK disk
    class RJ,R2 backup
```

| StorageClass | replicas | reclaim | use |
|---|---|---|---|
| `longhorn` (default) | 2 (cross-node) | Retain | every ordinary workload — Loki, Tempo, Postgres, the kensan workspace (RWX), … |
| `longhorn-no-backup` | 2 (cross-node) | Retain | intended for reconstructable, high-churn data. It does **not** keep volumes out of the backup jobs: Longhorn adds any volume without a recurring job to the `default` group. To be removed; exclude a volume by labelling it `recurring-job-group.longhorn.io/default=disabled` |

## Design rationale

**Three principles thread the whole design:**

1. **One engine, no exceptions.** Every PV is Longhorn — one operational surface for snapshots, backups, monitoring, and disaster recovery. `local-path` was retired after its `reclaim=Delete` semantics turned a pruned PVC into physically destroyed data; a provisioner with no replication and no backup story has no place under stateful workloads.
2. **Assume mistakes at every layer.** `reclaimPolicy: Retain` on both StorageClasses (a deleted PVC leaves the volume intact), `Prune=false` annotated on the StorageClasses and RecurringJobs *individually* — annotating the parent Application does **not** protect child resources, proven the hard way when a PVC got pruned (PR #366) — and `nodeDrainPolicy: block-if-contains-last-replica` so a routine drain can't evict the last copy. When a node dies, `nodeDownPodDeletionPolicy` force-deletes its pods so they restart elsewhere on the surviving copy.
3. **Backups need zero per-app wiring.** Every `longhorn` volume is auto-enrolled into the `default` recurring group: daily local snapshots (retain 14), weekly + monthly backups pushed to Cloudflare R2 (retain 8 / 12). An app owner never decides "should this be backed up" — it already is. Restores are rehearsed, not assumed: [restore-test runbook](https://github.com/yu-min3/kensan-lab/blob/main/docs/runbooks/longhorn-restore-test.md).

Concrete choices:

- **Replicas only on real disks.** Longhorn's DaemonSets (manager / csi-plugin / instance-manager) run on all nodes — a pod on a Pi5 can attach a volume whose replica lives on m4neo via iSCSI — and the Pi disks exclude new replicas. The second physical replica target is the dedicated HDD on sense, added once by hand: [Adding a Longhorn disk](https://github.com/yu-min3/kensan-lab/blob/main/docs/runbooks/longhorn-add-disk.md).
- **Check replicas per volume.** Every class requests two copies, but only for volumes created after the change. A volume keeps the count it was created with: raise existing ones per volume and confirm two healthy replicas on distinct nodes.
- **Capacity guards for co-located disks:** over-provisioning capped at 50%, minimal available 25%, because the Longhorn disk currently shares the node's root filesystem.
- **Observability is wired in:** ServiceMonitor exposes `longhorn_volume_actual_size`, `longhorn_backup_state` etc. to Prometheus; backup freshness is part of cluster health, not a thing you check manually.

## Related

- Longhorn settings SoT: [`longhorn/values.yaml`](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/storage/longhorn/values.yaml) — replica placement, R2 target, capacity guards (heavily annotated)
- Disaster recovery: [Longhorn restore test runbook](https://github.com/yu-min3/kensan-lab/blob/main/docs/runbooks/longhorn-restore-test.md)
- Node topology & scheduling constraints: [`.claude/rules/kubernetes-cluster.md`](https://github.com/yu-min3/kensan-lab/blob/main/.claude/rules/kubernetes-cluster.md)
- Prune-protection rules (per-resource annotation): [`.claude/rules/gitops-workflow.md`](https://github.com/yu-min3/kensan-lab/blob/main/.claude/rules/gitops-workflow.md)
