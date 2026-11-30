# Homeboard

A self-hosted DakBoard replacement for Raspberry Pi displaying your family's calendars and live local weather on a 16:9 landscape wall display.

![Homeboard Demo](docs/demo.png)

## Features

- **Private iCal / ICS Calendars** — Works with Google Calendar, Apple iCloud, Outlook, and Cozi with zero OAuth setup. Supports recurring events (`RRULE`, `EXDATE`), all-day/multi-day events, and color coding per family member.
- **Live Local Weather** — Current conditions, feels-like, wind, humidity, hourly forecast strip, and 5-day forecast with temperature range bars for any city worldwide (powered by free, no-API-key [Open-Meteo](https://open-meteo.com/) with built-in city search and °F/°C support).
- **4-Week Rolling / Month Grid + Upcoming Agenda** — Designed for across-the-room legibility on 16:9 displays.
- **Phone-Friendly Settings UI** — Open `http://<pi-ip>:3000/settings` from any phone or laptop on your Wi-Fi to set your weather location, add/test calendars, pick colors, and tweak display preferences.
- **Kiosk Ready** — Auto-hiding cursor, overnight dimming schedule, subtle burn-in pixel shift, offline cache resilience, and one-command Raspberry Pi systemd + Chromium kiosk setup.

---

## Quick Start (Local Development)

```bash
npm install
npm run dev
```

- Dashboard: `http://localhost:5173`
- Settings: `http://localhost:5173/settings`
- Backend API: `http://localhost:3000`

Production build & run locally:

```bash
npm run build
npm start
# Open http://localhost:3000
```

---

## Deploying to Raspberry Pi

1. Flash **Raspberry Pi OS with Desktop** (64-bit recommended) using Raspberry Pi Imager, and configure Wi-Fi + SSH + auto-login to Desktop.
2. Copy or clone this repo onto your Pi (e.g. `~/homeboard`):
   ```bash
   git clone https://github.com/bsharpe/homeboard.git ~/homeboard
   cd ~/homeboard
   ```
3. Run the installer:
   ```bash
   chmod +x pi/install.sh
   ./pi/install.sh
   ```
4. Reboot to launch full-screen kiosk mode automatically:
   ```bash
   sudo reboot
   ```
5. From your phone or laptop on the same Wi-Fi, open `http://<pi-ip>:3000/settings` (or `http://homeboard.local:3000/settings` if your Pi hostname is `homeboard`) to search and set your city/timezone and paste your family's private ICS calendar links.

---

## Finding Your Private ICS Calendar Links

- **Google Calendar:** Open [calendar.google.com](https://calendar.google.com) → hover over a calendar → **Settings and sharing** → scroll to **Integrate calendar** → copy **Secret address in iCal format**.
- **Apple iCloud:** Open [icloud.com/calendar](https://www.icloud.com/calendar) → click the share icon next to a calendar → enable **Public Calendar** → copy the link (`webcal://` links are converted automatically).
- **Outlook / Cozi:** Open calendar sharing/publish settings and copy the `.ics` link.

---

## Keyboard Shortcuts (on the Display)

- `S` — Open Settings
- `R` — Force refresh calendars & weather

## Configuration File

Settings are stored in `data/config.json` (created automatically on first boot). You can edit it via `/settings` or directly on disk.

---

## Raspberry Pi Local Network Self-Healing

`pi/install.sh` automatically configures Wi-Fi reliability and installs a local systemd watchdog (`homeboard-net-watchdog.timer`, running every 60 seconds) so the Pi can recover from dropped Wi-Fi/internet connections without manual intervention:

1. **Prevents Wi-Fi Sleep Drops** — Disables Wi-Fi power saving (`wifi.powersave = 2`) and enables unlimited NetworkManager reconnect retries (`connection.autoconnect-retries = 0`).
2. **Diagnoses the Failure Layer** — Distinguishes between broken DNS (`dns_failed`), local Wi-Fi/link drops (`link_down`), and upstream ISP outages where the router is still reachable (`wan_down`).
3. **Escalating Local Recovery Ladder**:
   - **~2 min:** Refreshes DNS or reconnects Wi-Fi/DHCP (`nmcli` or `wpa_cli`/`dhcpcd`)
   - **~4 min:** Cycles Wi-Fi radio / interface down & up
   - **~6 min:** Restarts `NetworkManager` (or `wpa_supplicant`/`dhcpcd`)
   - **~9 min:** Reloads the Wi-Fi kernel driver (e.g. `brcmfmac`) on `link_down`
   - **~15 min:** Last-resort guarded reboot (only on local link failure — never during an upstream ISP outage, and strictly capped with a 15 min boot grace period, 2 h cooldown, and max 3 reboots per 24 h)
4. **Immediate Board Refresh** — As soon as connectivity returns, the watchdog calls `POST http://127.0.0.1:3000/api/refresh` so calendars, weather, and market data update right away.

Useful commands on the Pi:

```bash
# View watchdog status JSON
~/homeboard/pi/net-watchdog.sh --status

# Check watchdog logs
journalctl -u homeboard-net-watchdog -n 50 --no-pager

# Test without modifying network interfaces
sudo ~/homeboard/pi/net-watchdog.sh --dry-run

# Optional: disable automatic last-resort reboot
echo 'ALLOW_REBOOT=0' | sudo tee /etc/default/homeboard-net-watchdog
```
