# Tomorrow's Demo Cheat Sheet (`_network`)

You have **3 rock-solid ways** to run the demo across two machines (yours + your professor's Windows machine):

---

## Way 1: Same Wi-Fi or Phone Hotspot (LAN IP)
> **Pro tip:** University Wi-Fi (`eduroam`, etc.) often blocks laptop-to-laptop traffic. Connecting both laptops to your **Phone Hotspot** makes LAN IPs work 100% of the time!

1. **On your laptop (Linux)**:
   ```bash
   cd _network
   ./start_linux.sh
   ```
   It prints your LAN IP (e.g. `192.168.43.120`). Open `http://localhost:3000/disabled` on one machine.
2. **On your Professor's Windows machine**:
   - **Option 1A (Zero install)**: Just open Chrome/Edge and paste `http://<YOUR_IP>:3000/normal`.
   - **Option 1B (Using Docker on Prof's Windows machine)**: Run `start_windows.bat` (or `docker compose up --build`) inside `_network`, open `http://localhost:3000`, paste `<YOUR_IP>` into **"Option B — Paste Peer Machine IP"**, click **Connect**, and click **2. Normal User**!

---

## Way 2: Over Any Internet Network (Bypasses Campus Firewalls!)
If you and your professor are on restricted campus Wi-Fi or completely different internet connections:

1. On the host machine (with Docker running):
   - **Windows**: Double-click `start_internet_windows.bat`
   - **Linux**: Run `./start_internet_linux.sh`
2. Watch the terminal output for the public tunnel URL:
   ```
   https://something-random-words.trycloudflare.com
   ```
3. Copy that `https://....trycloudflare.com` URL:
   - Either open it directly in the browser on both machines (`/disabled` on one, `/normal` on the other), **OR**
   - Paste it into the **"Connect IP"** box inside your Professor's local Docker UI (`http://localhost:3000`)!

---

## Windows Firewall Note (Only if Hosting on Windows LAN)
If the **Windows** machine is the host and your laptop connects to the Windows IP over Wi-Fi, allow port `3000` when Windows Defender Firewall prompts you (or run once in Admin PowerShell):
```powershell
New-NetFirewallRule -DisplayName "ISL Demo Port 3000" -Direction Inbound -LocalPort 3000 -Protocol TCP -Action Allow
```
