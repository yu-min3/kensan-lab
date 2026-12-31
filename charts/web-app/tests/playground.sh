#!/usr/bin/env bash
set -euo pipefail
chart="$(cd "$(dirname "$0")/.." && pwd)"
# Use the real release to catch accidental drift between env, workload selectors and policy.
ai="$(helm template app-ai "$chart" -n app-ai -f "$chart/../../apps/ai/deploy/values.yaml")"
grep -q OTEL_EXPORTER_OTLP_TRACES_ENDPOINT <<<"$ai"
grep -q 'http://trace-archive.ai-gateway-lab:4318/v1/traces' <<<"$ai"
yq 'select(.kind == "NetworkPolicy")' - <<<"$ai" | yq -e '
  (.metadata.namespace // "app-ai") == "app-ai" and .metadata.annotations."argocd.argoproj.io/sync-wave" == "-1" and
  .spec.podSelector.matchLabels."app.kubernetes.io/name" == "ai-playground" and
  .spec.podSelector.matchLabels."app.kubernetes.io/instance" == "app-ai" and
  (.spec.ingress | length) == 1 and (.spec.ingress[0].from | length) == 1 and
  .spec.ingress[0].from[0].namespaceSelector.matchLabels."kubernetes.io/metadata.name" == "istio-system" and
  .spec.ingress[0].from[0].podSelector.matchLabels."gateway.networking.k8s.io/gateway-name" == "gateway-prod"' - >/dev/null
actual="$(yq 'select(.kind == "NetworkPolicy")' - <<<"$ai" | yq -r '.spec.egress[] |
  .to[] as $peer | .ports[] |
  [$peer.namespaceSelector.matchLabels."kubernetes.io/metadata.name",
   ($peer.podSelector.matchLabels.app // $peer.podSelector.matchLabels."k8s-app"),
   .protocol, .port] | join(" ")' -)"
diff -u - <(echo "$actual") <<'EXPECTED'
ai-gateway-lab ai-router TCP 8080
ai-gateway-lab trace-archive TCP 4318
kube-system kube-dns UDP 53
kube-system kube-dns TCP 53
EXPECTED

yq 'select(.kind == "Deployment")' - <<<"$ai" | yq -e '(
  .spec.template.spec.serviceAccountName == "ai-playground" and
  .spec.template.spec.volumes[0].projected.sources[0].serviceAccountToken.audience == "kensan-ai-lab")' - >/dev/null
echo "PASS: Playground"
