# Golden Path: shipping an app via Backstage

The end-to-end walkthrough of the platform's fully-automated App Developer (AD) path: **one Backstage form → a running, observable, SSO-protected application** — without the developer ever editing platform YAML.

This is the human-facing counterpart to the architecture page ([`kubernetes/backstage/README.md`](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/backstage/README.md)) and the role model ([PE / AD split](https://github.com/yu-min3/kensan-lab/blob/main/.claude/rules/environment-separation.md)).

```mermaid
%%{init: {"flowchart": {"htmlLabels": true}} }%%
flowchart LR
    AD["App Developer"] -->|one form| BS["Backstage template"]
    BS --> REPO["App repository<br/>code · CI · deploy · TechDocs"]
    BS --> PR["Platform PR<br/>Argo CD Application"]
    BS --> CAT["Catalog entry"]
    PR -->|PE review + merge| ARGO["Argo CD"]
    REPO --> ARGO
    ARGO --> LIVE["Running app<br/>SSO · zero trust · observability"]
```

## What one form submission produces

| Artifact | Where | Owner |
|---|---|---|
| App repository (code, Dockerfile, CI, `deploy/`, TechDocs) | `github.com/<owner>/<repo>` (new) | AD |
| Argo CD `Application` CR | PR against `kensan-lab` → `kubernetes/argocd/applications/apps/<name>/` | PE reviews, then Argo CD |
| Catalog entry + TechDocs | Backstage (`catalog-info.yaml` auto-registered) | AD |

<figure>
  <img src="../assets/showcase/backstage-catalog.png" alt="Backstage entity page for the kensan component — ownership, system, tags, relations, source, and TechDocs" width="900">
  <figcaption>A live catalog entry on this platform: the component is discoverable with ownership, system relations, source, and TechDocs in one place.</figcaption>
</figure>

## Walkthrough

### 1. Create from the template

Open Backstage (`backstage.platform.yu-min3.com` — SSO happens at the Gateway, no separate Backstage login) → **Create…** → **FastAPI Application**.

Fill in:

- **Application Name** — lowercase letters and digits. Becomes the Argo CD Application name (`app-<name>`), the catalog component name, and the image name.
- **Owner** — picked from the catalog (Group/User).
- **Repository Location** — where the new app repo is created. Argo CD authenticates to any repo under the org prefix via credential templates, so no per-repo secret setup is needed.
- **Domain / System** — catalog placement ([`backstage/catalog/`](https://github.com/yu-min3/kensan-lab/tree/main/backstage/catalog) defines the domains).

### 2. The scaffolder runs three actions

1. **`publish:github`** — creates the app repository from the skeleton: FastAPI service, Dockerfile, a GitHub Actions build-and-push workflow (GHCR), `deploy/values.yaml` (including Namespace and ServiceMonitor settings), `catalog-info.yaml`, and an MkDocs TechDocs skeleton.
2. **`publish:github:pull-request`** — opens a PR against `kensan-lab` adding the Application CR under `kubernetes/argocd/applications/apps/<name>/`. Deliberately a PR, not a direct commit: the platform keeps its review gate even on the automated path.
3. **`catalog:register`** — the new component appears in the service catalog with TechDocs.

### 3. Platform Engineer merges the PR

Review checklist is short by construction — the CR is generated, scoped to `app-project`, and can only deploy into AD-owned namespaces. On merge, `platform-root` (App-of-Apps) discovers the new Application automatically; no Argo CD configuration is touched.

### 4. The app goes live

Argo CD renders the platform's `app-base` chart with the app's values to create the namespace, workload, routes and ServiceMonitor. In production, `serviceMonitor.enabled` also grants the monitoring pods access through the chart-managed NetworkPolicy. The generated manifests already integrate the platform:

- **Ingress + SSO** — HTTPRoute attaches to the shared Gateway; OIDC is enforced at the edge (oauth2-proxy ext_authz), so the app trusts authenticated headers and implements no login.
- **Network access** — for new production apps the chart restricts inbound HTTP to the production gateway and Prometheus. Outbound rules allow DNS and the selected telemetry collector. Review additional dependencies before deploying. Explore keeps its own network setup.
- **Observability** — a ServiceMonitor is included; telemetry goes to the central OTel Collector ([integration guide](../runbooks/observability-integration.md)).

### 5. Iterate

Day-2 development never re-enters the platform repo: push code → CI builds a multi-arch image to GHCR → bump the image tag in the app repo's `deploy/values.yaml` → Argo CD syncs. Secrets, when needed, are requested from the platform rails ([secret decision framework](../secret-management/index.md)).

## Current state and target model

The namespace model is one namespace per app (`app-<name>`, [ADR-006](../adr/006-namespace-naming.md) / [ADR-014](../adr/014-namespace-naming-label-contract-v2.md)) with the namespace and HTTPRoute owned by the app side — `app-kensan` runs this pattern, and the shared `app-prod` landing zone was retired with the migration (2026-07).

For new apps in this repository, keep the same layout under `apps/<name>/deploy/`.
The [registration command](https://github.com/yu-min3/kensan-lab/tree/main/kubernetes/argocd/applications/apps)
uses the Backstage Application template with in-repo paths and release names.
Existing applications can keep their original paths until migrated.
