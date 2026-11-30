#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
compose_files=(-f "${BLOK_COMPOSE_FILE:-compose.yaml}")
if [[ "${BLOK_OBSERVABILITY:-0}" == "1" ]]; then
  compose_files+=(-f compose.observability.yaml)
fi
exec docker compose --env-file "${BLOK_ENV_FILE:-.env}" "${compose_files[@]}" "$@"
