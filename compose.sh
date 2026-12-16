#!/bin/sh
set -eu
# Compose treats an exported empty value as overriding the project's .env.
[ -n "${WORKER_CPUS:-}" ] || unset WORKER_CPUS
[ -n "${WORKER_MEMORY_LIMIT:-}" ] || unset WORKER_MEMORY_LIMIT
[ -n "${WORKER_TEMP_STORAGE_LIMIT:-}" ] || unset WORKER_TEMP_STORAGE_LIMIT
exec docker compose "$@"
