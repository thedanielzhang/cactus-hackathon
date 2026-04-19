#!/usr/bin/env bash
# Run the cloud_server FastAPI app for local dev.
# Exposes /infer/llm, /infer/stt, /infer/stt/ws on ${PORT:-8010}.
# The desktop app's STT pipeline defaults to ws://localhost:8010/infer/stt/ws;
# override via NEXT_PUBLIC_STT_WS_URL if you change PORT here.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${PORT:-8010}"
exec python3 -m uvicorn cloud_server.app:create_app --factory --port "$PORT" --reload "$@"
