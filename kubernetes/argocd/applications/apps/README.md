# Register an application

The platform reviews one Argo CD Application per app. Its sources connect the
[shared chart](../../../../charts/app-base/README.md) to app-owned values and
optional raw resources. Keep workload configuration in the app.

| App location | Values | Registration |
|---|---|---|
| External repository | `deploy/values.yaml` | [Backstage scaffold](../../../../backstage/templates/fastapi-template/skeleton/.backstage/kubernetes/argocd/applications/apps/APPDIR/app.yaml) |
| New in-repo app | `apps/<name>/deploy/values.yaml` | Same scaffold with repository-relative paths and release `app-<name>` |
| Existing legacy releases | See each Application's valueFiles | Migrate separately, preserving release names, shared namespaces and extra sources |

## Chart revisions

Production pins only the chart source to a full commit SHA from the platform
repository. Values and raw resources follow their own branches. Update the
chart source of one release at a time, starting with Canary. Check the Helm
diff in Manifest CI before merging. To roll back, revert the pin together
with any incompatible values changes.

New registrations use the production Backstage template's `chartRevision`.
Changing this default does not upgrade existing registrations. Explore keeps
`main` in its local Gitea repository. When regenerating an existing registration,
write to a temporary file first to avoid truncating its current pin.

## In-repo example

Place any additional YAML in [deploy/resources](../../../../apps/ai/deploy/resources/).
Use `namespace.create: true` for a new namespace. Only one release should create a shared namespace. Keep existing standalone namespaces with their current owner.
For a new registration, create the target directory and run from the repository root:

```sh
python3 scripts/register-app.py ai > app-ai.yaml && mv app-ai.yaml kubernetes/argocd/applications/apps/app-ai/app.yaml
python3 scripts/register-app.py --check
python3 scripts/render-apps.py
```

Review the diff before committing. CI checks all apps with `apps/*/deploy/values.yaml`.
Regenerate when adding or removing the resources directory or changing the
scaffold. Routine image and configuration changes only touch app-owned files.
Manifest CI compares the PR base and merge checkout by release and resource identity. The job summary lists additions, changes and removals without displaying values. Run `python3 scripts/render-apps.py --base /path/to/base-checkout` locally. External values and raw manifests are outside this comparison.

Edge login and access to protected backends require separate platform approval.
