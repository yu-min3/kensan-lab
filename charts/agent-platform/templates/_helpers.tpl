{{- define "agent-platform.labels" -}}
app.kubernetes.io/name: agent-platform
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "agent-platform.selector" -}}
app.kubernetes.io/name: agent-platform
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "agent-platform.image" -}}
{{- if not (regexMatch "^.+@sha256:[a-f0-9]{64}$" .) -}}
{{- fail "all workload images must include a sha256 digest" -}}
{{- end -}}
{{- . -}}
{{- end -}}

{{- define "agent-platform.peer" -}}
{{- if or (not (kindIs "map" .matchLabels)) (empty .matchLabels) -}}
{{- fail "network peer requires nonempty matchLabels" -}}
{{- end -}}
- namespaceSelector:
    matchLabels:
      kubernetes.io/metadata.name: {{ required "network peer requires namespace" .namespace | quote }}
  podSelector:
    matchLabels:
      {{- toYaml .matchLabels | nindent 6 }}
{{- end -}}

{{- define "agent-platform.containerSecurity" -}}
allowPrivilegeEscalation: false
capabilities:
  drop: [ALL]
{{- end -}}

{{- define "agent-platform.podSecurity" -}}
runAsNonRoot: true
runAsUser: {{ . }}
runAsGroup: {{ . }}
fsGroup: {{ . }}
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{- define "agent-platform.boolean" -}}
{{- if not (kindIs "bool" .value) -}}
{{- fail (printf "%s must be a boolean" .name) -}}
{{- end -}}
{{- end -}}
