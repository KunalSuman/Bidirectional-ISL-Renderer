@echo off
setlocal

echo ==============================================================
echo   ISL Network Demo - OVER THE INTERNET Mode (Cloudflare Tunnel)
echo ==============================================================
echo Watch the logs below for a link ending in:
echo     https://xxxx-xxxx.trycloudflare.com
echo Copy-paste that URL into any browser or into the Remote IP box!
echo ==============================================================

docker compose -f docker-compose.yml -f docker-compose.internet.yml up --build
