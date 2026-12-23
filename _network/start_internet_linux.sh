#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"

PORT="${PORT:-3000}"

echo "=============================================================="
echo "  ISL Network Demo - OVER THE INTERNET Mode"
echo "=============================================================="

# 1. Start the local Node.js + SpaCy server in the background
PORT="$PORT" node server.js &
SERVER_PID=$!

cleanup() {
  echo ""
  echo "Stopping ISL server..."
  kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Wait until local server is ready
echo "Waiting for local server on http://127.0.0.1:${PORT} ..."
for _ in $(seq 1 40); do
  if curl -sf "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

echo ""
echo "Local server is UP! Opening public HTTPS tunnel..."
echo "Copy the https:// URL printed below and paste it on your Professor's machine."
echo "Press Ctrl+C to stop both the tunnel and the server."
echo "=============================================================="
echo ""

# 2. Pick the best available zero-account tunnel automatically (no docker compose needed):
#    Priority: local cloudflared -> plain docker cloudflared -> built-in SSH (localhost.run)
if command -v cloudflared >/dev/null 2>&1; then
  echo "[TUNNEL] Using local cloudflared..."
  cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:${PORT}"
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  echo "[TUNNEL] Using Docker cloudflared (TryCloudflare)..."
  docker run --rm --network=host cloudflare/cloudflared:latest \
    tunnel --no-autoupdate --url "http://127.0.0.1:${PORT}"
else
  echo "[TUNNEL] Using built-in SSH tunnel (localhost.run - zero account needed)..."
  ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 \
    -R "80:127.0.0.1:${PORT}" nokey@localhost.run
fi
