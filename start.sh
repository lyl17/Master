#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [[ "${1:-}" == "--dev" ]]; then
  echo "Starting English Mimic Studio (DEV mode with hot reload)..."
  echo "  Backend:  http://127.0.0.1:8000"
  echo "  Frontend: http://localhost:5173"
  echo ""
  .venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload &
  BACKEND_PID=$!
  cleanup() {
    echo ""
    echo "Stopping servers..."
    kill "$BACKEND_PID" 2>/dev/null || true
  }
  trap cleanup EXIT INT TERM
  cd frontend
  npm run dev
else
  # Rebuild frontend/dist if missing OR if any frontend source file is newer than index.html
  NEED_BUILD=0
  if [[ ! -f "frontend/dist/index.html" ]]; then
    NEED_BUILD=1
  elif find frontend/src frontend/index.html frontend/package.json -type f -newer frontend/dist/index.html | grep -q .; then
    NEED_BUILD=1
  fi
  if [[ "$NEED_BUILD" -eq 1 ]]; then
    echo "Building updated frontend for single-process mode..."
    (cd frontend && npm run build)
  fi
  echo "Starting English Mimic Studio (Single-Process mode)..."
  echo "  Open: http://127.0.0.1:8000"
  echo "  (Tip: pass --dev for Vite hot-reload mode)"
  echo ""
  exec .venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8000
fi
