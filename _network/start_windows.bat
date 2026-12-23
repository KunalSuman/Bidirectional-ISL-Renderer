@echo off
setlocal

echo ========================================================
echo   ISL Network Demo - Windows Docker Launcher (LAN/Wi-Fi)
echo ========================================================

for /f "usebackq delims=" %%I in (`powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notmatch 'vEthernet|Docker|WSL|Loopback' } | Select-Object -First 1 -ExpandProperty IPAddress)"`) do set HOST_LAN_IP=%%I

if defined HOST_LAN_IP (
  echo Detected Windows LAN IP : %HOST_LAN_IP%
  echo Shareable URL           : http://%HOST_LAN_IP%:3000
  echo Disabled User URL       : http://%HOST_LAN_IP%:3000/disabled
  echo Normal User URL         : http://%HOST_LAN_IP%:3000/normal
) else (
  echo Could not auto-detect Wi-Fi IP ^(run ipconfig to check^).
)
echo ========================================================

docker compose up --build
