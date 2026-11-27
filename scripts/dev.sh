#!/usr/bin/env bash
# Start Mock ML (:8001), Mock ТОиР (:8002) and the app (:8000) together. Ctrl+C stops all.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "No .env — copying .env.example. Put your LLM key into .env." && cp .env.example .env
fi
if [ ! -x mocks/neurodvs/.venv/bin/uvicorn ]; then
  echo "Installing mock services…"
  if command -v uv >/dev/null; then
    uv venv -q mocks/neurodvs/.venv && VIRTUAL_ENV=mocks/neurodvs/.venv uv pip install -q -r mocks/neurodvs/requirements.txt
  else
    python3 -m venv mocks/neurodvs/.venv && mocks/neurodvs/.venv/bin/pip install -q -r mocks/neurodvs/requirements.txt
  fi
fi

pids=()
cleanup() { kill "${pids[@]}" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

(cd mocks/neurodvs && exec .venv/bin/uvicorn mock_ml.app:app --port 8001 --log-level warning) & pids+=($!)
(cd mocks/neurodvs && exec .venv/bin/uvicorn mock_toir.app:app --port 8002 --log-level warning) & pids+=($!)
go build -o bin/server ./cmd/server
./bin/server & pids+=($!)
echo "Open http://localhost:8000"
wait
