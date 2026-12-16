# Backstage catalog

| Environment | User and group source | Configuration |
| --- | --- | --- |
| Local | Guest login and owner groups from `local/groups.yaml` | `app-config.local.yaml` |
| Explore | Disposable demo account and team in `explore/demo.yaml`, served by Gitea | Explore ConfigMap |
| Production | Keycloak directory, refreshed every five minutes | `app-config.kubernetes.yaml` |

Only `domains/` is copied into the runtime image. The local and production
catalogs share those domain and system definitions. Manage production users
and teams in [Keycloak](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/backstage/README.md#keycloak-directory).

## Adding a New Domain

1. Create a new file in `domains/`:
   ```yaml
   # domains/my-domain.yaml
   apiVersion: backstage.io/v1alpha1
   kind: Domain
   metadata:
     name: my-domain
     description: Description of the domain
   spec:
     owner: team-name
   ```

2. Add related systems:
   ```yaml
   ---
   apiVersion: backstage.io/v1alpha1
   kind: System
   metadata:
     name: my-system
     description: System description
   spec:
     owner: team-name
     domain: my-domain
   ```

3. Commit and deploy (via GitOps)
