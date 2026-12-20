# Add a second physical copy to a bound claim

Changing a StorageClass affects newly provisioned volumes. For a bound claim, change the Longhorn Volume and keep its original PVC, PV and CSI handle. The reviewed Job below patches one Volume. Its ServiceAccount can only read and patch that named Volume.

## Before promotion

Complete the RWO and RWX canary on the dedicated sense disk. Check application latency and disk space during a rebuild. Confirm a recoverable copy for the selected workload and verify both nodes have healthy storage connectivity. Use one open promotion at a time. A successful Job means the controller accepted the desired count. Rebuild completion is a separate check.

## Promote one claim

From the repository root, select the kubeconfig context for the intended cluster. For the authentication database:

```sh
tool=scripts/longhorn/replicate-claim.py
ns=platform-auth-prod
claim=postgresql-data-postgresql-0
python3 "$tool" inspect "$ns" "$claim"
out=$(mktemp)
if python3 "$tool" render "$ns" "$claim" > "$out"; then
  cp "$out" "kubernetes/storage/longhorn/resources/replicate-$ns-$claim.yaml"
fi
```

Review the generated Role's single target, the Job's UID/health checks, hard node anti-affinity and the change from one to two. Commit the manifest and open a PR. Render refuses unless the sense dedicated disk is the only schedulable target outside m4neo and fits Longhorn's over-provisioning limit. Argo CD creates the RBAC before the Job. If the Job fails, inspect the current state and events, then render again with `--attempt 2` and replace the manifest, because Argo CD does not re-run an existing Job. When a retry finds two configured replicas, proceed to verification. Reverting the promotion manifest removes the Job and its RBAC, leaving the live Volume and replica count in place.

```sh
python3 "$tool" verify "$ns" "$claim"
```

Verify requires a healthy attached Volume and exactly two running, connected RW copies, one physically on each host. Check the application before removing the completed Job manifest and moving to the next claim. If disk capacity or latency degrades, pause promotions and preserve both copies. A node marked Unknown may still write. Fence the old writer before a forced RWO detach.

## Order and acceptance

| Stage | Claims | Check after each promotion |
|---|---|---|
| Login | Authentication PostgreSQL | Realm query, new login and token refresh. Keycloak 26 stores sessions in this database, so measure login and refresh latency during the rebuild |
| Workspace | Shared workspace, then Syncthing configuration | Write and reopen a test file, verify sync and markport read |
| Vault | Data and audit for each Raft member, one claim at a time | Active endpoint and at least two healthy voting members, successful audit writes |
| Remaining applications | Canary, Konro, Backstage DB | PVC-backed application read and write |
| Monitoring | Grafana, Alertmanager, Tempo, Loki, Prometheus | Ingestion/query and authentication latency during rebuild |

During a maintenance window, test planned eviction separately from abrupt loss. Measure time until login, token refresh and workspace writes succeed with m4neo absent. Verify the returning node receives a rebuilt copy. Backups on R2 remain necessary to recover an earlier data version.
