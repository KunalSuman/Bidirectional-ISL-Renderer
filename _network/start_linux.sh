#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"

HOST_LAN_IP=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -vE '^(127\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)' | head -n 1 || true)
export HOST_LAN_IP

echo "========================================================"
echo "  ISL Network Demo - Linux Launcher (LAN / Wi-Fi)"
if [ -n "$HOST_LAN_IP" ]; then
  echo "  Your LAN IP       : $HOST_LAN_IP"
  echo "  Shareable URL     : http://$HOST_LAN_IP:3000"
  echo "  Disabled User URL : http://$HOST_LAN_IP:3000/disabled"
  echo "  Normal User URL   : http://$HOST_LAN_IP:3000/normal"
fi
echo "========================================================"

if [ "${USE_DOCKER:-0}" = "1" ] && command -v docker >/dev/null 2>&1; then
  if docker compose version >/dev/null 2>&1; then
    docker compose up --build
  else
    docker build -t isl-network-demo .
    docker run --rm -p 0.0.0.0:3000:3000 -e HOST_LAN_IP="$HOST_LAN_IP" isl-network-demo
  fi
else
  npm start
fi
