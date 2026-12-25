#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR/backend"

if [[ -f ".venv/Scripts/python.exe" ]]; then
  VENV_PY=".venv/Scripts/python.exe"
elif [[ -f ".venv/bin/python" ]]; then
  VENV_PY=".venv/bin/python"
else
  echo "ERROR: backend/.venv not found. Run 'bash scripts/setup-gitbash.sh' first."
  exit 1
fi

ENV_ARGS=()
if [[ -f ".env" ]]; then
  ENV_ARGS+=(--env-file .env)
fi

echo "Starting NAQSH Print Studio FastAPI backend on http://127.0.0.1:8000 ..."
exec "$VENV_PY" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload "${ENV_ARGS[@]}"
