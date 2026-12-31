{{- define "app-base.name" -}}
{{- .Values.nameOverride | default .Release.Name -}}
{{- end }}

{{- define "app-base.labels" -}}
app.kubernetes.io/name: {{ include "app-base.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "app-base.selectorLabels" -}}
app.kubernetes.io/name: {{ include "app-base.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "app-base.pvcName" -}}
{{- .Values.pvc.name | default (printf "%s-data" (include "app-base.name" .)) -}}
{{- end }}

{{- define "app-base.otelEndpoint" -}}
{{- $otel := .Values.otel -}}
{{- $peers := .Files.Get "files/network-peers.yaml" | fromYaml -}}
{{- $collector := required "unknown otel.collector" (index $peers.collectors $otel.collector) -}}
{{- range .Values.env -}}
  {{- if has .name (list "OTEL_EXPORTER_OTLP_ENDPOINT" "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") -}}
    {{- fail "set the exporter endpoint through otel, not env" -}}
  {{- end -}}
{{- end -}}
{{- default (printf "http://%s.%s:%v" $collector.service $collector.namespace $collector.port) $otel.endpoint -}}
{{- end -}}
