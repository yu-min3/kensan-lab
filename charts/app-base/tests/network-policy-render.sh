#!/usr/bin/env bash
set -euo pipefail

chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(helm template sample "$chart" --namespace app-sample
  --set image.repository=example.invalid/demo,image.tag=v1,nameOverride=web,ports.http=8888)

policy() {
  "${base[@]}" "$@" | yq 'select(.kind == "NetworkPolicy")' -
}

test -z "$(policy)"
test -z "$(policy --set networkPolicy.egress.agentgateway=true)"
if policy --set networkPolicy.enabled=true --set-string networkPolicy.egress.agentgateway=false >/dev/null 2>&1; then
  echo "quoted false must not grant network access" >&2
  exit 1
fi

for gw in false true; do
  for trace in false true; do
    rendered="$(policy --set networkPolicy.enabled=true \
      --set networkPolicy.egress.agentgateway="$gw",networkPolicy.egress.traceArchive="$trace")"
    yq -e '
      .metadata.name == "web" and .metadata.namespace == "app-sample" and
      .metadata.annotations["argocd.argoproj.io/sync-wave"] == "-1" and
      .spec.podSelector.matchLabels["app.kubernetes.io/name"] == "web" and
      .spec.podSelector.matchLabels["app.kubernetes.io/instance"] == "sample" and
      (.spec.ingress | length) == 1 and (.spec.ingress[0].from | length) == 1 and
      .spec.ingress[0].from[0].namespaceSelector.matchLabels["kubernetes.io/metadata.name"] == "istio-system" and
      .spec.ingress[0].from[0].podSelector.matchLabels["gateway.networking.k8s.io/gateway-name"] == "gateway-prod" and
      .spec.ingress[0].ports[0].port == 8888
    ' - <<<"$rendered" >/dev/null
    expected=""
    if [[ $gw == true ]]; then expected+="ai-gateway-lab ai-router TCP 8080"$'\n'; fi
    if [[ $trace == true ]]; then expected+="ai-gateway-lab trace-archive TCP 4318"$'\n'; fi
    expected+="kube-system kube-dns UDP 53"$'\n'"kube-system kube-dns TCP 53"
    actual="$(yq -r '
      .spec.egress[] | .to[] as $peer | .ports[] |
      [$peer.namespaceSelector.matchLabels["kubernetes.io/metadata.name"],
       ($peer.podSelector.matchLabels.app // $peer.podSelector.matchLabels["k8s-app"]),
       .protocol, .port] | join(" ")
    ' - <<<"$rendered")"
    diff -u <(echo "$expected") <(echo "$actual")
  done
done
