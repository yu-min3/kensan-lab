# Application boundaries

The [registration guide](../argocd/applications/apps/README.md) describes how
Argo CD combines app-owned deployment files with the shared chart.

| Owner | Location |
|---|---|
| Application | [Canary](../../apps/canary/deploy/), [Kensan and Markport](../../apps/kensan/deploy/), [Konro](../../apps/konro/deploy/), [AI Playground](../../apps/ai/deploy/) |
| Platform | [Application registrations](../argocd/applications/apps/) and [app-base](../../charts/app-base/) |
| Platform observer | [Read-only RBAC](app-canary/observer/rbac.yaml) spans the application and Argo CD namespaces. It belongs to a separate Application under the platform project. |

Keep existing claims in the app's resources directory. Each release references
its claim by name. Only the primary release creates a shared namespace.
