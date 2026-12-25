#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> Checking Python 3.11..."
PY_CMD=""
if command -v py >/dev/null 2>&1 && py -3.11 -V >/dev/null 2>&1; then
  PY_CMD="py -3.11"
elif command -v python3.11 >/dev/null 2>&1; then
  PY_CMD="python3.11"
elif command -v python3 >/dev/null 2>&1; then
  PY_VER="$(python3 -c 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")')"
  if [[ "$PY_VER" == "3.11" ]]; then
    PY_CMD="python3"
  fi
fi

if [[ -z "$PY_CMD" ]]; then
  echo "ERROR: Python 3.11 not found."
  echo "Install Python 3.11 (64-bit) from https://www.python.org/downloads/windows/ and check 'Add python.exe to PATH'."
  exit 1
fi
echo "    Using: $PY_CMD ($($PY_CMD --version))"

echo "==> Checking Node.js..."
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js not found. Install Node.js 22 LTS from https://nodejs.org/"
  exit 1
fi
node -e '
const [maj, min] = process.versions.node.split(".").map(Number);
const ok = (maj === 20 && min >= 19) || maj >= 22 && (maj > 22 || min >= 12);
if (!ok) {
  console.error("ERROR: Node.js " + process.versions.node + " is too old. Need ^20.19.0 or >=22.12.0.");
  process.exit(1);
}
console.log("    Using Node.js " + process.versions.node);
'

echo "==> Setting up Python virtual environment in backend/.venv..."
if [[ ! -d "$ROOT_DIR/backend/.venv" ]]; then
  $PY_CMD -m venv "$ROOT_DIR/backend/.venv"
fi

if [[ -f "$ROOT_DIR/backend/.venv/Scripts/python.exe" ]]; then
  VENV_PY="$ROOT_DIR/backend/.venv/Scripts/python.exe"
elif [[ -f "$ROOT_DIR/backend/.venv/bin/python" ]]; then
  VENV_PY="$ROOT_DIR/backend/.venv/bin/python"
else
  echo "ERROR: Could not locate python inside backend/.venv."
  exit 1
fi

echo "==> Installing pinned backend dependencies..."
"$VENV_PY" -m pip install --upgrade pip
"$VENV_PY" -m pip install -r "$ROOT_DIR/backend/requirements-dev.txt"

echo "==> Installing frontend dependencies..."
npm install

echo ""
echo "Setup complete."
echo "Terminal 1 (backend):  bash scripts/start-backend.sh"
echo "Terminal 2 (frontend): bash scripts/start-frontend.sh"
