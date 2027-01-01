# apps

Application workloads that the platform exists to run. Infrastructure and
platform services live in the sibling directories; everything here is a tenant.

New in-repo apps keep deployment files beside their code under `apps/<name>/deploy/`. See [registration](../argocd/applications/apps/README.md).

## Existing layout

- [Kensan and Markport](../../apps/kensan/deploy/) use the shared web-app chart.
- [Konro](../../apps/konro/deploy/) uses web-app with a single-writer PVC.
- `app-canary/` retains only its Namespace and PVC. See [retirement checks](app-canary/README.md).

Each application follows the `app-{name}` flat namespace convention with the
three-axis labels; the Argo CD `Application` CRs that deploy them are in
`../argocd/applications/apps/`.

## Related

- Namespace naming and labels: [ADR-006](../../docs/adr/006-namespace-naming.md) · [ADR-014](../../docs/adr/014-namespace-naming-label-contract-v2.md)
- How an application gets here: [Backstage Golden Path](../../docs/architecture/backstage-golden-path.md)
