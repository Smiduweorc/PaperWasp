{{- define "paperwasp.selector" -}}
app.kubernetes.io/name: paperwasp
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .name }}
{{- end }}

{{- define "paperwasp.meta" -}}
name: {{ .root.Release.Name }}-{{ .name }}
labels:
  {{- include "paperwasp.selector" . | nindent 2 }}
  app.kubernetes.io/managed-by: {{ .root.Release.Service }}
  helm.sh/chart: {{ .root.Chart.Name }}-{{ .root.Chart.Version }}
{{- end }}

{{- define "paperwasp.image" -}}
{{- $image := .root.Values.image -}}
{{- $digest := get $image.digests .image -}}
{{ required "image.registry is required" $image.registry }}/{{ .image }}
{{- if $digest }}@{{ $digest }}{{ else }}:{{ $image.tag | default .root.Chart.AppVersion }}{{ end }}
{{- end }}

{{- define "paperwasp.container" -}}
imagePullPolicy: {{ .Values.image.pullPolicy }}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities: { drop: [ALL] }
{{- end }}

{{- define "paperwasp.pod" -}}
automountServiceAccountToken: false
enableServiceLinks: false
{{- with .Values.image.pullSecrets }}
imagePullSecrets: {{ toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{- define "paperwasp.settings" -}}
{{- $v := .root.Values -}}
{{- $url := ternary $v.urls.admin $v.urls.app (eq .name "admin") | required "urls.app and urls.admin are required" -}}
- { name: SERVICE_NAME, value: {{ .name }} }
- { name: WEB_URL, value: {{ $url | quote }} }
- { name: APP_URL, value: {{ $v.urls.app | quote }} }
- { name: ADMIN_URL, value: {{ $v.urls.admin | quote }} }
- { name: CORS_ORIGIN, value: {{ $url | quote }} }
- { name: JWT_ISSUER, value: {{ $url | quote }} }
- { name: JWT_AUDIENCE, value: "{{ $url }}/trpc" }
- { name: MAIL_FROM, value: {{ required "mailFrom is required" $v.mailFrom | quote }} }
- { name: S3_ENDPOINT, value: {{ required "storage.endpoint is required" $v.storage.endpoint | quote }} }
- { name: S3_WORKER_ENDPOINT, value: {{ $v.storage.endpoint | quote }} }
- { name: S3_PUBLIC_ENDPOINT, value: {{ required "urls.files is required" $v.urls.files | quote }} }
- { name: S3_REGION, value: {{ $v.storage.region | quote }} }
- { name: S3_BUCKET, value: {{ $v.storage.bucket | quote }} }
- { name: AUDIT_S3_ENDPOINT, value: {{ $v.audit.endpoint | default $v.storage.endpoint | quote }} }
- { name: AUDIT_BUCKET, value: {{ $v.audit.bucket | quote }} }
- { name: AUDIT_KEEP_DAYS, value: {{ $v.audit.keepDays | quote }} }
- { name: QUEUE_WINDOW, value: {{ $v.queueWindow | quote }} }
{{- if has .name (list "api" "admin") }}
- { name: SURFACE, value: {{ ternary "admin" "user" (eq .name "admin") }} }
- { name: WEB_ROOT, value: /app/web/{{ ternary "admin" "user" (eq .name "admin") }} }
- { name: TRUSTED_PROXY_HOPS, value: {{ $v.trustedProxyHops | quote }} }
{{- end }}
{{- if eq .name "admin" }}
- { name: SESSION_HOURS, value: "1" }
{{- end }}
{{- if eq .name "notifier" }}
- { name: EGRESS_PROXY_URL, value: "http://{{ .root.Release.Name }}-egress:4750" }
{{- end }}
{{- /* Every process checks all settings when it starts, also those it does not use. These
stand in for what a process is deliberately not given. */}}
{{- range $setting, $users := dict
  "AMQP_URL" (list "api" "gateway" "dispatcher" "notifier")
  "SMTP_URL" (list "api" "admin")
  "S3_ACCESS_KEY" (list "api" "admin" "gateway" "dispatcher" "buckets")
  "S3_SECRET_KEY" (list "api" "admin" "gateway" "dispatcher" "buckets")
  "DATABASE_URL" (list "api" "admin" "gateway" "dispatcher" "notifier" "sealer" "migrate") }}
{{- if not (has $.name $users) }}
- { name: {{ $setting }}, value: {{ get (dict "AMQP_URL" "amqp://unused" "SMTP_URL" "smtp://unused" "DATABASE_URL" "postgres://unused") $setting | default "unused" | quote }} }
{{- end }}
{{- end }}
{{- end }}

{{- define "paperwasp.spread" -}}
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: ScheduleAnyway
    labelSelector: { matchLabels: { {{- include "paperwasp.selector" . | replace "\n" ", " -}} } }
{{- end }}

{{- /* 996 is the user "clamav" in the image. The group lets it write to a new volume. */}}
{{- define "paperwasp.clamavUser" -}}
{ runAsNonRoot: true, runAsUser: 996, runAsGroup: 996, fsGroup: 996, fsGroupChangePolicy: OnRootMismatch, seccompProfile: { type: RuntimeDefault } }
{{- end }}
