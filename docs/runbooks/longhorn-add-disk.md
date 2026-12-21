# Adding a Longhorn Disk (sense HDD)

One-time procedure to add a second disk to Longhorn so volumes can keep a copy outside m4neo. Written for the SATA HDD on sense, mounted at `/data`. The same steps apply to any node.

Longhorn keeps the disk list on its Node object (`nodes.longhorn.io`), not in Git. m4neo's disk was added the same way.

## Prerequisites

- The HDD is formatted ext4 and mounted at `/data` through `/etc/fstab`, identified by UUID
- The Longhorn Application is `Synced/Healthy` in Argo CD

## Procedure

### 1. Confirm the device (on sense)

```sh
lsblk -o NAME,SIZE,MODEL,FSTYPE,UUID,MOUNTPOINTS
findmnt /data
grep ' /data ' /etc/fstab
```

`/data` must be the SATA HDD, and the fstab line must use that UUID. Stop if it points at the OS SSD or another filesystem.

### 2. Keep kubelet off a missing HDD (on sense)

If the HDD fails to mount, `/data/longhorn` would fall back to the OS disk. Make kubelet depend on the mount so the node goes NotReady instead:

```sh
sudo mkdir -p /etc/systemd/system/kubelet.service.d
printf '[Unit]\nRequiresMountsFor=/data\n' | sudo tee /etc/systemd/system/kubelet.service.d/20-require-data.conf
sudo systemctl daemon-reload
sudo mkdir -p /data/longhorn
```

### 3. Exclude Longhorn devices from multipathd (on sense, only if it runs)

```sh
systemctl is-active multipathd
```

If it is `active`, stop it from claiming Longhorn's iSCSI devices (`IET` / `VIRTUAL-DISK`):

```sh
printf 'blacklist {\n    device {\n        vendor "^IET$"\n        product "^VIRTUAL-DISK$"\n    }\n}\n' | sudo tee /etc/multipath/conf.d/longhorn.conf
sudo multipathd reconfigure
```

### 4. Register the disk

```sh
kubectl -n longhorn-system patch nodes.longhorn.io sense --type merge -p '
spec:
  disks:
    data-hdd:
      path: /data/longhorn
      diskType: filesystem
      allowScheduling: true
      storageReserved: 295279001600   # 275 GiB kept free for other use of the HDD
      tags: []
'
kubectl -n longhorn-system get nodes.longhorn.io sense -o json \
  | jq '.status.diskStatus["data-hdd"] | {storageMaximum, conditions: [.conditions[] | {type, status}]}'
```

`Ready` and `Schedulable` must be `True`. With the 50% over-provisioning setting, about 320 GiB of the HDD can hold replicas.

Volumes whose Pod runs on sense and that have a single copy may move that copy to the HDD, because data locality is `best-effort`.

### 5. Check with a disposable volume

`temp/longhorn-add-disk-check.yaml` (gitignored, delete after the check):

```yaml
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata: { name: longhorn-disk-check }
provisioner: driver.longhorn.io
reclaimPolicy: Delete
parameters: { numberOfReplicas: "2" }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: disk-check, namespace: default }
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: longhorn-disk-check
  resources: { requests: { storage: 1Gi } }
---
apiVersion: v1
kind: Pod
metadata: { name: disk-check, namespace: default }
spec:
  containers:
    - name: writer
      image: busybox:1.36
      command: [sh, -c, "date > /data/now && sync && sleep 3600"]
      volumeMounts: [{ name: data, mountPath: /data }]
  volumes: [{ name: data, persistentVolumeClaim: { claimName: disk-check } }]
```

```sh
kubectl apply -f temp/longhorn-add-disk-check.yaml
kubectl wait --for=condition=Ready pod/disk-check --timeout=3m
VOL=$(kubectl get pvc disk-check -o jsonpath='{.spec.volumeName}')
kubectl -n longhorn-system get replicas.longhorn.io -l longhornvolume=$VOL \
  -o custom-columns=NODE:.spec.nodeID,DISK:.spec.diskPath,STATE:.status.currentState
```

Expect one running replica on m4neo (`/opt/longhorn`) and one on sense (`/data/longhorn`).

```sh
kubectl delete -f temp/longhorn-add-disk-check.yaml
```

## Rollback

Set `allowScheduling: false` on `data-hdd` with the same patch, evict its replicas from the Longhorn UI (Node → Edit disk → Eviction requested), then remove the disk entry once it holds no replicas.
