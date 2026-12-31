#!/usr/bin/env bash
set -euo pipefail
chart="$(cd "$(dirname "$0")/.." && pwd)"
base=(helm template sample "$chart" -n app-sample
  --set image.repository=example.invalid/demo,image.tag=v1,nameOverride=web,ports.http=8888)

test -z "$("${base[@]}" | yq 'select(.kind == "NetworkPolicy")' -)"
base+=(--set networkPolicy.enabled=true)
policy() { "${base[@]}" "$@" | yq 'select(.kind == "NetworkPolicy").spec' -; }
reject() {
  if "${base[@]}" "$@" >/dev/null 2>&1; then
    echo "unexpectedly accepted: $*" >&2
    exit 1
  fi
}

# Private workload: isolation is explicit even with zero allow rules.
policy --set networkPolicy.dns=false | yq -e '
  (.policyTypes | join(",")) == "Ingress,Egress" and .ingress == null and .egress == null' - >/dev/null
policy --set networkPolicy.egress=false | yq -e '
  (.policyTypes | join(",")) == "Ingress" and .egress == null' - >/dev/null
policy --set networkPolicy.ingress=false | yq -e '
  (.policyTypes | join(",")) == "Egress" and .ingress == null and (.egress | length) == 1' - >/dev/null

# Web serving and scraping are independent of each other and of tracing.
web=(--set httproute.enabled=true --set 'httproute.hostnames[0]=widget.example.org')
policy "${web[@]}" | yq -e '
  (.ingress[0].from | length) == 1 and
  .ingress[0].ports[0].port == 8888 and
  (.egress | length) == 1 and .egress[0].to[0].podSelector.matchLabels."k8s-app" == "kube-dns"' - >/dev/null
policy --set serviceMonitor.enabled=true | yq -e '
  (.ingress[0].from | length) == 1 and
  .ingress[0].from[0].namespaceSelector.matchLabels."kubernetes.io/metadata.name" == "monitoring"' - >/dev/null
standard="$("${base[@]}" "${web[@]}" --set serviceMonitor.enabled=true,otel.enabled=true)"
yq 'select(.kind == "NetworkPolicy").spec' - <<<"$standard" | yq -e '
  (.ingress[0].from | length) == 2 and
  .ingress[0].from[1].podSelector.matchLabels."app.kubernetes.io/instance" == "prometheus-kube-prometheus-prometheus" and
  (.egress | length) == 2 and
  .egress[0].to[0].namespaceSelector.matchLabels."kubernetes.io/metadata.name" == "monitoring" and
  .egress[0].to[0].podSelector.matchLabels.component == "standalone-collector" and
  .egress[0].ports[0].port == 4318' - >/dev/null
grep -q 'http://otel-collector-opentelemetry-collector.monitoring:4318' <<<"$standard"

# Use the real release to catch accidental drift between env, workload selectors and policy.
ai="$(helm template app-ai "$chart" -n app-ai -f "$chart/../../apps/ai/deploy/values.yaml")"
grep -q OTEL_EXPORTER_OTLP_TRACES_ENDPOINT <<<"$ai"
grep -q 'http://trace-archive.ai-gateway-lab:4318/v1/traces' <<<"$ai"
yq 'select(.kind == "NetworkPolicy")' - <<<"$ai" | yq -e '
  .metadata.namespace == "app-ai" and .metadata.annotations."argocd.argoproj.io/sync-wave" == "-1" and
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

reject --set-string serviceMonitor.enabled=false
reject --set networkPolicy.prometheus=true
reject --set otel.enabled=true --set 'env[0].name=OTEL_EXPORTER_OTLP_TRACES_ENDPOINT'
reject --set-string networkPolicy.agentgateway=false
reject --set networkPolicy.egress.traceArchive=true
reject --set networkPolicy.unknown=true
reject --set networkPolicy.ingress=false,networkPolicy.egress=false
reject --set networkPolicy.ingress=false,serviceMonitor.enabled=true
reject --set networkPolicy.egress=false,networkPolicy.agentgateway=true
reject --set networkPolicy.dns=false,networkPolicy.agentgateway=true
reject --set networkPolicy.dns=false,otel.enabled=true
reject --set otel.enabled=true,otel.collector=unknown
reject --set otel.enabled=true,otel.endpoint=http://custom
reject "${web[@]}" --set httproute.gateway.namespace=other
reject --set-string httproute.enabled=false
echo "PASS: network policy, standard web app and Playground"
