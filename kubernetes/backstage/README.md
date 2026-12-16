# Backstage: the platform's front door, golden paths instead of tickets

The Internal Developer Platform (IDP) surface — service catalog, TechDocs, and scaffolding templates — built around one idea: **an app developer ships to the cluster through a template, never by hand-editing platform YAML.**

**Design thesis:** **Backstage is the only interface App Developers need.** The Golden Path template scaffolds a complete app repository (code, Dockerfile, manifests, TechDocs) and opens a PR that registers the app with Argo CD — the platform's GitOps machinery stays invisible. Backstage itself is deliberately boring to operate: one Deployment, one Postgres, native Keycloak OIDC, and secrets on static rails.

**What you'll find here:** the deploy definition for Backstage (Pattern B, raw manifests — [ADR-018](https://github.com/yu-min3/kensan-lab/blob/main/docs/adr/018-backstage-manifests-placement.md)), how the Golden Path turns a form into a running app, and the auth/DB integration quirks worth stealing — what it actually takes to run Backstage behind a zero-trust gateway.

## Components

| file | role |
|---|---|
| `backstage-deployment.yaml` | Backstage app+backend (single image from `backstage/`, port 7007, amd64 / high-performance node) |
| `postgresql-statefulset.yaml` + `postgresql-initdb-configmap.yaml` | Postgres 16 backing store — 12 plugin DBs pre-created for DR determinism (`pluginDivisionMode: database`) |
| `*-external-secret.yaml` / `ghcr-pull-secret.yaml` | Static creds via ESO — GitHub token, Postgres cred, GHCR pull token |
| `httproute.yaml` | Attaches to `gateway-platform` (`backstage.platform.yu-min3.com`) |
| `namespace.yaml` / `network-policy.yaml` / `pdb.yaml` | `backstage` ns — PSA baseline, Istio injection, default-deny + explicit allows |

Source code lives at [`backstage/`](https://github.com/yu-min3/kensan-lab/tree/main/backstage) (integrated in this repo, not a separate one); scaffolding templates at [`backstage/templates/`](https://github.com/yu-min3/kensan-lab/tree/main/backstage/templates).

## Keycloak directory

The production backend imports the kensan realm every five minutes. Sign-in
keeps the OIDC email resolver. The directory client uses client credentials
and only needs query-groups, query-users and view-users on realm-management.
The reader can see the realm directory. The catalog imports a subset.
Keep the admin client resolution in `backstage/package.json` until the provider
ships a compatible client. Version 26.3.4 requests `//admin/serverinfo`, which
Keycloak 26.8.3 rejects. Check group imports and removal after upgrades.

- Add enabled users with a verified, unique email to the top-level
  `backstage-users` group. Permission checks are disabled in this installation,
  so grant this only to trusted users. Existing sessions may outlive changes.
- Create top-level groups named `team-<slug>`. For instance,
  `team-platform-engineering` owns catalog entries as `platform-engineering`.
  Assign members directly. Reserve `backstage-users` as an access group.
  Use lowercase catalog-compatible usernames and slugs (up to 63 characters).
  A user's optional `backstageDisplayName` attribute overrides the login name.
- Platform privilege groups remain independent. Local development and Explore
  use their own fixtures. Do not configure the reader in those environments.

### Rollout

1. After upgrading to Keycloak 26, run [the directory bootstrap](https://github.com/yu-min3/kensan-lab/blob/main/bootstrap/keycloak/README.md#backstage-directory-on-keycloak-26)
   with `--catalog-only` and Vault available. Verify the reader roles and initial membership in Keycloak.
   Confirm the user's email is verified and matches the login claim.
2. Sync the reader ExternalSecret and check Ready. The current image keeps
   its existing Deployment until the new release is ready.
3. In the image promotion PR, add this required variable to the Backstage
   container together with the new digest. Restart pods after credential rotation.

   ```yaml
   - name: KEYCLOAK_CATALOG_CLIENT_SECRET
     valueFrom:
       secretKeyRef:
         name: backstage-catalog-reader
         key: KEYCLOAK_CATALOG_CLIENT_SECRET
   ```


   Check provider processing, owner links and fresh sign-in. If an old static
   location still owns an entity, resolve the source conflict before proceeding.
   Check that an unassigned user cannot sign in. Removing directory membership
   takes a successful sync. Revoke sessions in the IdP for urgent offboarding.
4. If the transition fails, restore the previous image and Deployment together.
   Keep a separate operator session until the new login has been verified.

## Golden Path: form → running app

```mermaid
%%{init: {"flowchart": {"htmlLabels": true}} }%%
flowchart LR
    AD["App Developer<br/>fills the template form"] --> SCAF["Backstage scaffolder"]

    SCAF -->|"publish:github"| REPO["new app repo<br/>code ｜ Dockerfile ｜ manifests/<br/>catalog-info ｜ TechDocs"]
    SCAF -->|"PR to kensan-lab"| CR["Application CR<br/>applications/apps/&lt;name&gt;/"]
    SCAF -->|"catalog:register"| CAT["Service catalog"]

    CR -->|merge| ARGO["Argo CD<br/>(platform-root discovers it)"]
    REPO --> ARGO
    ARGO --> NS["app namespace<br/>(app-project)"]

    classDef default fill:#26221D,stroke:#4A4232,color:#FCFAF6
    classDef actor fill:#8A4B12,stroke:#FDBA74,color:#FCFAF6
    classDef git fill:#075985,stroke:#38BDF8,color:#FCFAF6
    classDef run fill:#2F6B45,stroke:#7AC99A,color:#FCFAF6
    class AD actor
    class REPO,CR,CAT git
    class ARGO,NS run
```

One form submission produces three artifacts: a complete app repository the developer owns, a reviewable PR that registers the app with GitOps, and a catalog entry with TechDocs. The developer never touches `kubernetes/` — the `app-project` AppProject caps what their Application may deploy ([`kubernetes/argocd/README.md`](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/argocd/README.md)).

Step-by-step walkthrough: [Golden Path guide](https://github.com/yu-min3/kensan-lab/blob/main/docs/architecture/backstage-golden-path.md).

## Design rationale

**Three principles thread the whole design:**

1. **Registration is a PR, not an API call.** The scaffolder does not push into `kensan-lab` directly — it opens a pull request adding the Application CR. The platform keeps its review gate even on the fully-automated path, and a bad template run is a closed PR, not a live deployment.
2. **Backstage owns authentication and application identity.** Istio passes the Backstage hosts through as app-native auth, Backstage performs OIDC directly with Keycloak, and the verified email claim is mapped to an explicitly registered Catalog User. Unregistered identities fail closed. Backstage then issues its own token for plugin APIs, matching the native-auth pattern already used by Argo CD and Grafana ([ADR-022](https://github.com/yu-min3/kensan-lab/blob/main/docs/adr/022-backstage-native-oidc.md)).
3. **Deploy definition next to every other component, source next to no other.** Manifests moved from `backstage/manifests/` to `kubernetes/backstage/` so that `kubernetes/` is the single answer to "what runs on the cluster" and manifest CI covers it ([ADR-018](https://github.com/yu-min3/kensan-lab/blob/main/docs/adr/018-backstage-manifests-placement.md)). The app source stays at top-level `backstage/` — it's a workload we build, not platform config.

Concrete choices:

- **Secrets stay static, deliberately.** Backstage owns 12 plugin database schemas; Vault dynamic credentials (fresh role per lease) break plugin-DB ownership on rotation, so its Postgres cred is Vault static via ESO — a worked example of the "does this secret really need Vault dynamic?" framework in [`kubernetes/secrets/README.md`](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/secrets/README.md).
- **Plugin DBs are pre-created for disaster recovery.** Backstage creates its 12 databases on first boot, but recovery shouldn't depend on app-side behavior — an initdb ConfigMap pre-creates them so a fresh Postgres converges deterministically.
- **Postgres opts out of the mesh.** The Istio sidecar corrupts the PostgreSQL wire protocol on startup, so the StatefulSet carries `sidecar.istio.io/inject: false` — same exception as every other Postgres on the platform.
- **GitHub tokens are split READ / WRITE.** The in-cluster `GITHUB_TOKEN` (catalog, TechDocs, scaffolder reads) is a read-scoped PAT; `write:packages` never enters the cluster ([token convention](https://github.com/yu-min3/kensan-lab/blob/main/docs/secret-management/index.md)).

## Related

- Golden Path walkthrough (AD perspective): [`docs/architecture/backstage-golden-path.md`](https://github.com/yu-min3/kensan-lab/blob/main/docs/architecture/backstage-golden-path.md)
- Manifest placement decision: [ADR-018](https://github.com/yu-min3/kensan-lab/blob/main/docs/adr/018-backstage-manifests-placement.md) · Gateway auth model: [ADR-002](https://github.com/yu-min3/kensan-lab/blob/main/docs/adr/002-authentication-authorization-architecture.md) / [ADR-010](https://github.com/yu-min3/kensan-lab/blob/main/docs/adr/010-istio-native-oauth2-absent.md)
- App source, local dev, image build: [`backstage/README.md`](https://github.com/yu-min3/kensan-lab/blob/main/backstage/README.md)
- Roles and namespace model (PE / AD split): [`.claude/rules/environment-separation.md`](https://github.com/yu-min3/kensan-lab/blob/main/.claude/rules/environment-separation.md)
