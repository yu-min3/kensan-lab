# Two Replicas for Existing Volumes

One-time procedure to raise existing Longhorn volumes from one replica to two: one on m4neo, one on the sense HDD. A StorageClass change only reaches volumes created after it. An existing volume keeps its own `spec.numberOfReplicas`, so it is raised on the Volume object. The PVC, PV and Pod stay as they are, and the application keeps running while the replica is built.

## Prerequisites

- The sense HDD is registered and `Ready` / `Schedulable` ([Adding a Longhorn disk](longhorn-add-disk.md))
- Every volume to raise is `attached` and `healthy`. A detached volume gets its second replica only when it is attached again, so leave unused ones for later
- The volumes fit on the HDD. Longhorn cannot place a replica that does not fit, and the volume stays at one replica

List the current state:

```sh
kubectl -n longhorn-system get volumes.longhorn.io -o json | jq -r '.items[]
  | [.metadata.name, .status.kubernetesStatus.namespace + "/" + .status.kubernetesStatus.pvcName,
     (.spec.size | tonumber / 1073741824 | tostring + "Gi"), .spec.numberOfReplicas,
     .status.state, .status.robustness] | @tsv' | sort -k2 | column -t
```

## Raise one volume

```sh
VOL=<volume name from the list>
kubectl -n longhorn-system patch volumes.longhorn.io "$VOL" --type merge -p '{"spec":{"numberOfReplicas":2}}'
until [ "$(kubectl -n longhorn-system get volumes.longhorn.io "$VOL" -o jsonpath='{.status.robustness}')" = healthy ] \
  && [ "$(kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume="$VOL" -o json \
          | jq '[.items[] | select(.status.currentState == "running")] | length')" = 2 ]; do sleep 10; done
kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume="$VOL" \
  -o custom-columns=NODE:.spec.nodeID,DISK:.spec.diskPath,STATE:.status.currentState
```

While the new replica is built the volume shows `degraded`. Done when it is `healthy` with one running replica on m4neo (`/opt/longhorn`) and one on sense (`/data/longhorn`). Check the application, then raise the next volume. Raise one at a time: the rebuild runs over the 1 GbE link and the HDD.

## Order

Small and hard-to-replace data first, the large Prometheus volume last.

| Stage | Claims | Check after each |
|---|---|---|
| Login | `platform-auth-prod/postgresql-data-postgresql-0` | Login and token refresh |
| Workspace | `app-kensan/kensan-workspace`, then `app-kensan/syncthing-config` | Write and reopen a file, Syncthing in sync |
| Vault | `vault/data-vault-N` and `vault/audit-vault-N`, one claim at a time | `vault status` unsealed, Raft has three voters |
| Applications | Backstage, Konro and canary databases, then the AI lab claims | The application reads and writes |
| Monitoring | Grafana, Alertmanager, Tempo, Loki, then Prometheus | Dashboards query, new samples arrive |

## Rollback

Patch the volume back to `"numberOfReplicas":1`. Longhorn removes one replica, so check that the one it keeps is healthy.
