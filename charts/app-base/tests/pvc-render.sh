#!/usr/bin/env bash
# Cover disabled storage, existing claims and chart-created claims independently.
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
render() {
  helm template app-demo "$chart" --namespace app-demo \
    --set image.repository=example.invalid/demo,image.tag=v1 "$@"
}
claim() { yq 'select(.kind == "PersistentVolumeClaim")' -; }
mounted_claim() {
  yq -r 'select(.kind == "Deployment").spec.template.spec.volumes[]? |
    select(.name == "data").persistentVolumeClaim.claimName' -
}

disabled="$(render)"
test -z "$(claim <<<"$disabled")"
test -z "$(mounted_claim <<<"$disabled")"

existing="$(render --set pvc.enabled=true,pvc.create=false,pvc.name=shared)"
test -z "$(claim <<<"$existing")"
test "$(mounted_claim <<<"$existing")" = shared

check_created() {
  local name="$1" release pvc
  shift
  release="$(render --set pvc.enabled=true "$@")"
  pvc="$(claim <<<"$release")"
  test "$(yq -r '.metadata.name' - <<<"$pvc")" = "$name"
  test "$(mounted_claim <<<"$release")" = "$name"
  yq -e '
    .metadata.annotations["argocd.argoproj.io/sync-options"] == "Prune=false" and
    .metadata.annotations["helm.sh/resource-policy"] == "keep"
  ' - <<<"$pvc" >/dev/null
}
check_created app-demo-data
check_created web-data --set nameOverride=web
check_created my-data --set nameOverride=web,pvc.name=my-data

# In Go templates a quoted "false" would otherwise request a new claim.
for flag in enabled create; do
  if render --set pvc.enabled=true --set-string "pvc.$flag=false" >/dev/null 2>&1; then
    echo "accepted a string for pvc.$flag" >&2
    exit 1
  fi
done
echo "PASS: PVC creation, retention and mount selection"
