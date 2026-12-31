{{- define "app.name" -}}{{ .Values.name | default (trimPrefix "app-" .Release.Name) }}{{- end }}
{{- define "app.owner" -}}{{ trimPrefix "app-" .Release.Namespace }}{{- end }}
{{- define "app.platform" -}}{{ .Files.Get "files/platform.yaml" }}{{- end }}

{{- define "app.labels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
{{- end }}

{{- define "app.image" -}}
{{- if and .tag .digest }}{{ fail "image: tag と digest は片方だけ" }}{{ end -}}
{{- if .digest }}{{ .repository }}@{{ .digest }}{{ else }}{{ .repository }}:{{ required "image: tag か digest が必要" .tag }}{{ end -}}
{{- end }}

{{- define "app.containerSecurity" -}}
runAsNonRoot: true
runAsUser: {{ . }}
runAsGroup: {{ . }}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities: {drop: ["ALL"]}
seccompProfile: {type: RuntimeDefault}
{{- end }}

{{- define "app.podSpec" -}}
{{- $root := . }}{{- $v := .Values }}
{{- $p := include "app.platform" $root | fromYaml }}
{{- $adv := $v.advanced | default dict }}
{{- $c := $v.connects | default dict }}
{{- $st := $v.storage | default dict }}
serviceAccountName: {{ include "app.name" $root }}
automountServiceAccountToken: false
securityContext:
  {{- $sc := dict "runAsNonRoot" true "fsGroup" (int64 $v.user) "seccompProfile" (dict "type" "RuntimeDefault") }}
  {{- toYaml (mergeOverwrite $sc ($adv.podSecurityContext | default dict)) | nindent 2 }}
{{- with $adv.initContainers }}
initContainers:
  {{- range . }}
  - securityContext: {{- include "app.containerSecurity" (int64 $v.user) | nindent 6 }}
    {{- toYaml . | nindent 4 }}
  {{- end }}
{{- end }}
containers:
  - name: app
    image: {{ include "app.image" $v.image | quote }}
    {{- with $v.command }}
    command: {{- toYaml . | nindent 6 }}
    {{- end }}
    {{- with $v.args }}
    args: {{- toYaml . | nindent 6 }}
    {{- end }}
    securityContext: {{- include "app.containerSecurity" (int64 $v.user) | nindent 6 }}
    {{- if or $v.env $v.telemetry (index $c "agent-runtime") }}
    env:
      {{- range $k, $val := $v.env }}
      - {name: {{ $k }}, value: {{ $val | quote }}}
      {{- end }}
      {{- if $v.telemetry }}
      {{- $t := index $p.telemetry $v.telemetry }}
      {{- $url := printf "http://%s.%s:%v" $t.service $t.namespace $t.port }}
      {{- if $t.tracesOnly }}
      - {name: OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, value: "{{ $url }}/v1/traces"}
      {{- else }}
      - {name: OTEL_EXPORTER_OTLP_ENDPOINT, value: "{{ $url }}"}
      - {name: OTEL_SERVICE_NAME, value: "{{ include "app.name" $root }}"}
      {{- end }}{{- end }}
      {{- with index $c "agent-runtime" }}
      {{- $def := index $p.connections "agent-runtime" }}
      {{- $pre := .envPrefix }}
      {{- range $k, $val := $def.env }}
      - {name: {{ $pre }}{{ $k }}, value: "{{ $val }}"}
      {{- end }}
      - {name: {{ $pre }}CLIENT_ID, value: "{{ include "app.owner" $root }}-agent-runtime"}
      - {name: {{ $pre }}CA_FILE, value: "{{ $def.credentials.mountPath }}/ca.crt"}
      - {name: {{ $pre }}CLIENT_SECRET_FILE, value: "{{ $def.credentials.mountPath }}/{{ $def.credentials.property }}"}
      {{- end }}
    {{- end }}
    ports:
      - {name: http, containerPort: {{ $v.port }}}
    livenessProbe: &probe
      httpGet: {path: {{ $v.health | quote }}, port: http}
      initialDelaySeconds: 3
    readinessProbe: *probe
    {{- with $v.resources }}
    resources: {{- toYaml . | nindent 6 }}
    {{- end }}
    {{- if or $st $c.agentgateway (index $c "agent-runtime") $adv.volumeMounts }}
    volumeMounts:
      {{- if $st }}
      - {name: data, mountPath: {{ $st.path | quote }}, readOnly: {{ $st.readOnly | default false }}}
      {{- end }}
      {{- if $c.agentgateway }}
      - {name: identity, mountPath: {{ $p.connections.agentgateway.identity.mountPath }}, readOnly: true}
      {{- end }}
      {{- if index $c "agent-runtime" }}
      - {name: agent-runtime, mountPath: {{ (index $p.connections "agent-runtime").credentials.mountPath }}, readOnly: true}
      {{- end }}
      {{- with $adv.volumeMounts }}{{- toYaml . | nindent 6 }}{{- end }}
    {{- end }}
{{- if or $st $c.agentgateway (index $c "agent-runtime") $adv.volumes }}
volumes:
  {{- if $st }}
  - name: data
    persistentVolumeClaim: {claimName: {{ $st.claim | default $st.name | default (printf "%s-data" (include "app.name" $root)) }}, readOnly: {{ $st.readOnly | default false }}}
  {{- end }}
  {{- if $c.agentgateway }}
  - name: identity
    projected:
      sources:
        - serviceAccountToken: {path: token, audience: {{ $p.connections.agentgateway.identity.audience }}, expirationSeconds: 600}
  {{- end }}
  {{- if index $c "agent-runtime" }}
  - name: agent-runtime
    projected:
      defaultMode: 0440
      sources:
        - configMap: {name: agent-runtime-ca}
        - secret: {name: agent-runtime-credentials}
  {{- end }}
  {{- with $adv.volumes }}{{- toYaml . | nindent 2 }}{{- end }}
{{- end }}

{{- end }}

{{- define "app.peer" -}}
{{- if .cidr -}}
- ipBlock: {cidr: {{ .cidr }}}
{{- else -}}
- namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: {{ .namespace }}}}
  podSelector: {matchLabels: {{ toJson .labels }}}
{{- end -}}
{{- end }}

{{- /* 実行主体ごとに1件。許可はすべて宣言から導く */ -}}
{{- define "app.networkPolicy" -}}
{{- $root := . }}{{- $v := .Values }}
{{- $p := include "app.platform" $root | fromYaml }}
{{- $c := $v.connects | default dict }}
{{- $peers := list }}
{{- range $k, $enabled := $c }}{{- if and $enabled (hasKey $p.connections $k) }}{{- $peers = concat $peers (index $p.connections $k).peers }}{{- end }}{{- end }}
{{- if $v.telemetry }}{{- $peers = append $peers (index $p.telemetry $v.telemetry) }}{{- end }}
{{- $manageIngress := not ($v.advanced | default dict).openIngress }}
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ (include "app.name" $root) }}
  annotations: {argocd.argoproj.io/sync-wave: "-1"}
spec:
  podSelector:
    matchLabels: {{- include "app.labels" (dict "root" $root "name" (include "app.name" $root)) | nindent 6 }}
  policyTypes: [{{ if $manageIngress }}Ingress, {{ end }}Egress]
  {{- if and $manageIngress (or $v.expose.hosts $v.metrics) }}
  ingress:
    - from:
        {{- if $v.expose.hosts }}
        {{- include "app.peer" (dict "namespace" $p.gateway.namespace "labels" (dict "gateway.networking.k8s.io/gateway-name" $p.gateway.name)) | nindent 8 }}
        {{- end }}
        {{- if $v.metrics }}
        {{- include "app.peer" $p.prometheus | nindent 8 }}
        {{- end }}
      ports: [{port: {{ $v.port }}, protocol: TCP}]
  {{- end }}
  egress:
    {{- range $peers }}
    - to: {{- include "app.peer" . | nindent 8 }}
      ports: [{port: {{ .port }}, protocol: TCP}]
    {{- end }}
    {{- if $c.web }}
    - to: [{ipBlock: {cidr: 0.0.0.0/0, except: {{ toJson $p.web.except }}}}]
      ports: [{{ range $i, $n := $p.web.ports }}{{ if $i }}, {{ end }}{port: {{ $n }}, protocol: TCP}{{ end }}]
    {{- end }}
    {{- if or $peers $c.web }}
    - to: {{- include "app.peer" (dict "namespace" "kube-system" "labels" (dict "k8s-app" "kube-dns")) | nindent 8 }}
      ports: [{port: 53, protocol: UDP}, {port: 53, protocol: TCP}]
    {{- end }}
    {{- if not (or $peers $c.web) }} []{{ end }}
{{- end }}
