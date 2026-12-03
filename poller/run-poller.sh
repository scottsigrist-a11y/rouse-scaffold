#!/bin/bash
# Rouse VM poller — loop wrapper.
# Loads env from poller/.env (copy .env.example and fill it in), then runs
# the poller forever with the geospatial venv. Restart on crash after 10 s.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$DIR/.env"
  set +a
fi
VENV_PY="$HOME/workspace/beamng-poc/venv/bin/python"
while true; do
  "$VENV_PY" "$DIR/poller.py" "$@" || true
  echo "Poller exited; restarting in 10 s…" >&2
  sleep 10
done
