# Node recovery

`node-recovery` power-cycles a frozen node through its Tapo smart plug. It runs inside the cluster, watches node status through the API, and needs no inbound route.

Target nodes are listed in the [ConfigMap](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/resilience/node-recovery/configmap.yaml), each with its plug's IP and MAC; today they are m4neo and sense. Nothing else names a node, so adding one is a config change ([how](../runbooks/node-maintenance.md#add-a-target-node)). A node without a plug, such as the control plane today, still needs a person. When every node loses power at once, the plugs lose power too; the nodes start on their own when power returns.

## Where it sits

| Step | Who | Time |
|---|---|---|
| Notice | kubelet stops reporting; the node turns `NotReady` | ~1 min |
| Move | Pods are evicted to other nodes | ~5 min |
| **Restart** | **node-recovery cycles the plug** | **after 5 min NotReady** |
| Move back | The descheduler evicts pods from crowded nodes | next night, 04:00 JST |

## Decision

Every 30 seconds, for each target node, it skips the node if any of these hold:

| Check | Why |
|---|---|
| The API server does not answer `/readyz` | The fault may be on this side, not the node's |
| The node is `Ready`, or `NotReady` for less than 5 minutes | Let short blips heal; 5 minutes is measured from the Ready condition's `lastTransitionTime`, so a restarted or moved pod does not start counting again |
| The node is cordoned | Maintenance. See [Node maintenance](../runbooks/node-maintenance.md) |
| The node is the one this pod runs on | Cutting its own power would leave nobody to switch it back on. The pod moves within ~90 s and the new copy acts |
| kubelet (10250) or ssh (22) answers on the node's wired IP | The node is alive; only its kubelet is unwell |
| A cycle ran in the last 30 minutes | Give the node time to boot |
| Two cycles ran in the last 24 hours | Stop and leave it to a person |

Otherwise it writes the cycle time to the node annotation `node-recovery.kensan-lab/cycles`, then switches the plug off, waits 30 seconds and switches it on. The annotation patch carries the node's `resourceVersion`; if another copy wrote first, the API returns 409 and this copy does nothing. History lives on the node, so it survives restarts.

If a restart interrupts a cycle and the plug is left off, the next loop switches it back on. It only does this for plugs it cycled in the last 30 minutes, so a plug switched off by hand on a cordoned node stays off.

Each plug is matched by IP and MAC. A plug whose MAC differs is refused, so a DHCP change cannot point it at another device.

## Dry run

`DRY_RUN=true` (the default) runs every check and logs the decision, and emits a `WouldPowerCycle` Event at most once per 30 minutes per node. It never writes the annotation or touches a plug. Switch to `false` in [deployment.yaml](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/resilience/node-recovery/deployment.yaml) once the dry run has been checked.

## Notifications

Events on the Node (`PowerCycling`, `PowerCycled`, `PowerOnFailed`, `WouldPowerCycle`) and the pod log. No alert rule.

```sh
kubectl get events -n default --field-selector involvedObject.kind=Node,source=node-recovery
kubectl -n node-recovery logs deploy/node-recovery
```

## Permissions

| Area | Granted | Not granted |
|---|---|---|
| Kubernetes | `get` / `list` / `watch` on nodes; `patch` on nodes (the code patches only configured targets, and only the annotation); `create` events in `default` | Anything else |
| Network | API server; kubelet and ssh ports on nodes; the target plugs on TCP 80 (listed one by one); DNS | Everything else (CiliumNetworkPolicy, no ingress) |
| Tapo account | `secret/node-recovery/tapo` via ExternalSecret, mounted as files | Other namespaces |

The Tapo account comes from 1Password and is copied to Vault with `bootstrap/vault/sync-op.py tapo` ([Secret management](../secret-management/index.md)).

## Moving pods back

The scheduler only places a pod when it is created, so a node that comes back stays nearly empty while the others stay full. The [descheduler](https://github.com/kubernetes-sigs/descheduler) (SIG Scheduling) fixes that with its `LowNodeUtilization` plugin ([values](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/resilience/descheduler/values.yaml)):

| Setting | Value | Why |
|---|---|---|
| When | CronJob, 04:00 JST daily | Single-replica apps (kensan, markport, keycloak) blip for 1–2 min when evicted |
| Crowded / room | CPU or memory requests 10 points above / both 10 points below the average | Balance, not absolute load: when every node is full nothing moves |
| Nodes | Control plane excluded | It takes no workloads and would skew the average |
| Pods | emptyDir pods included; kube-system, longhorn-system, istio-system, argocd excluded | emptyDir here only holds caches, sidecar state and rendered config; data is on PVCs |
| Limits | 3 evictions per node per run, PDBs respected, `nodeFit` | Only evict a pod another node can take (arch, taints, resources) |

It only evicts; the regular scheduler picks the new node. Cordoned nodes never count as room, so maintenance needs nothing extra. Keep the chart's minor in step with Kubernetes (chart 0.33 for 1.33).

## Placement

One replica, no node pinning, image built for amd64 and arm64. Its `not-ready` / `unreachable` tolerations are 30 seconds (default 300), so it leaves a failed node before other pods do.

## Files

| Path | Content |
|---|---|
| [apps/node-recovery](https://github.com/yu-min3/kensan-lab/tree/main/apps/node-recovery) | Python code, tests, Dockerfile |
| [kubernetes/resilience/node-recovery](https://github.com/yu-min3/kensan-lab/tree/main/kubernetes/resilience/node-recovery) | Namespace, RBAC, network policy, ExternalSecret, ConfigMap (targets, plugs, limits), Deployment |
