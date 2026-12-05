{{/*
Resolve one application entry against the one it inherits from.

An application may declare `inheritFrom: <other application>`; its own keys are
then deep-merged over that application's. Unlike a YAML anchor in values.yaml,
which is resolved when that one file is parsed, this runs after Helm has merged
every -f and --set, so overriding the base application also reaches the ones
inheriting from it.

Returns the resolved application as YAML; callers pipe it through `fromYaml`.
*/}}
{{- define "fred.resolvedApp" -}}
{{- $app := .app -}}
{{- $base := index .root.Values.applications .app.inheritFrom -}}
{{- if not $base -}}
{{- fail (printf "applications.%s.inheritFrom: no application named %q" .name .app.inheritFrom) -}}
{{- end -}}
{{- if hasKey $base "inheritFrom" -}}
{{- fail (printf "applications.%s.inheritFrom: %q inherits too, which is not supported" .name .app.inheritFrom) -}}
{{- end -}}
{{- $resolved := mergeOverwrite (deepCopy $base) (deepCopy $app) -}}
{{- if and (eq .name "fred-agents-worker") $resolved.enabled -}}
  {{- if not $base.enabled -}}
    {{- fail "fred-agents-worker requires applications.fred-agents.enabled" -}}
  {{- end -}}
  {{- $cp := include "fred.managerConfiguration" .root | fromYaml -}}
  {{- $runtime := $base.configuration.app.runtime_id -}}
  {{- if not (hasKey (dig "capability_preparation" "workers" dict $cp.platform) $runtime) -}}
    {{- fail "fred-agents-worker requires a CP platform.capability_preparation.workers binding for the API runtime_id" -}}
  {{- end -}}
  {{- range $key := list "host" "namespace" -}}
    {{- if ne (index $resolved.configuration.scheduler.temporal $key) (index $cp.scheduler.lifecycle.temporal $key) -}}
      {{- fail (printf "fred-agents preparation and CP scheduler.lifecycle.temporal.%s must match" $key) -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- $resolved | toYaml -}}
{{- end -}}

{{/* Share manager runtime configuration; factory's Temporal connection also serves lifecycle work. */}}
{{- define "fred.managerConfiguration" -}}
{{- $config := deepCopy (index .Values.applications "control-plane-backend").configuration -}}
{{- $scheduler := $config.scheduler -}}
{{- $connection := $scheduler.temporal | default dict -}}
{{- range $key := list "host" "namespace" -}}
  {{- if hasKey $connection $key -}}
    {{- $_ := set $scheduler.lifecycle.temporal $key (index $connection $key) -}}
  {{- end -}}
{{- end -}}
{{- /* The manager refuses unknown keys: the shared connection is not one of its own. */ -}}
{{- $_ := unset $scheduler "temporal" -}}
{{- $config | toYaml -}}
{{- end -}}

{{/* Include chart-managed ConfigMaps and Secrets this pod consumes, including shared resources. */}}
{{- define "fred.deploymentConfigurationChecksum" -}}
{{- $names := list -}}
{{- range concat (.app.volumes | default list) (.app.extraVolumes | default list) -}}
  {{- with .configMap -}}
    {{- $names = append $names (printf "ConfigMap/%s" .name) -}}
  {{- end -}}
  {{- with .secret -}}
    {{- $names = append $names (printf "Secret/%s" .secretName) -}}
  {{- end -}}
  {{- range (.projected | default dict).sources -}}
    {{- with .configMap -}}
      {{- $names = append $names (printf "ConfigMap/%s" .name) -}}
    {{- end -}}
    {{- with .secret -}}
      {{- $names = append $names (printf "Secret/%s" .name) -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- range concat (.app.env | default list) (.app.extraEnvVars | default list) -}}
  {{- with (.valueFrom | default dict).configMapKeyRef -}}
    {{- $names = append $names (printf "ConfigMap/%s" .name) -}}
  {{- end -}}
  {{- with (.valueFrom | default dict).secretKeyRef -}}
    {{- $names = append $names (printf "Secret/%s" .name) -}}
  {{- end -}}
{{- end -}}
{{- range .app.envFrom -}}
  {{- with .configMapRef -}}
    {{- $names = append $names (printf "ConfigMap/%s" .name) -}}
  {{- end -}}
  {{- with .secretRef -}}
    {{- $names = append $names (printf "Secret/%s" .name) -}}
  {{- end -}}
{{- end -}}
{{- $checksums := list -}}
{{- range $names | uniq | sortAlpha -}}
  {{- with get $.configurationChecksums . -}}
    {{- $checksums = append $checksums . -}}
  {{- end -}}
{{- end -}}
{{- if $checksums -}}
  {{- $checksums | join "," | sha256sum -}}
{{- end -}}
{{- end -}}
