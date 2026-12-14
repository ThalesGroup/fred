#!/usr/bin/env bash
set -euo pipefail

endpoint=$1
shift

listeners() {
    lsof -nP -tiTCP"$endpoint" -sTCP:LISTEN 2>/dev/null || true
}

if command -v lsof >/dev/null; then
    workspace=$(pwd -P)
    pids=()
    while IFS= read -r pid; do
        [[ -n $pid ]] || continue
        cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' || true)
        if [[ $cwd != "$workspace" ]]; then
            kill -0 "$pid" 2>/dev/null || continue
            printf 'Port %s is held by PID %s outside %s.\n' "${endpoint#:}" "$pid" "$workspace" >&2
            exit 1
        fi
        pids+=("$pid")
    done <<< "$(listeners)"

    if (( ${#pids[@]} > 0 )); then
        kill "${pids[@]}" 2>/dev/null || true
        for ((attempt=0; attempt<50; attempt++)); do
            [[ -z $(listeners) ]] && break
            sleep 0.2
        done
        if [[ -n $(listeners) ]]; then
            printf 'Port %s is still busy after stopping the previous service.\n' "${endpoint#:}" >&2
            exit 1
        fi
    fi
fi

unset CONFIG_FILE DATABASE_URL ALEMBIC_CONFIG_FILE
exec "$@"
