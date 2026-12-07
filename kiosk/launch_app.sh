#!/bin/bash
# One-click launcher for lora-smart-led-strips-app-launcher.desktop: starts the backend if it
# isn't already running (e.g. lora-smart-led-strips-app-backend.service isn't installed/enabled
# on this device), then hands off to start_kiosk.sh for the browser, which
# already knows how to wait for the backend to come up. The systemd services
# in this folder are still the recommended always-on setup; this script is
# the "just double-click the icon" path so the client doesn't need them
# installed for the app to start.
#
# Doubles as the "restore" path for the in-app minimize button
# (app/routes/system.py minimize_browser()): if Chromium is already running
# (just hidden, not killed), re-show and focus that window instead of
# launching a second one. Uses wlrctl (Wayland/labwc, confirmed on
# hardware) -- `wlrctl toplevel focus chromium` un-minimizes and focuses
# in one call, confirmed working directly on-device.
# Repo root, derived from this script's location so it works wherever the
# repo is cloned (e.g. ~/lora-smart-led-strips-app, or ~/led-kiosk on
# devices deployed before the rename).
APP_DIR="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"

if pgrep -f chromium > /dev/null; then
  wlrctl toplevel focus chromium
  exit 0
fi

if ! curl -s http://127.0.0.1:8000/api/status > /dev/null; then
  cd "$APP_DIR"
  nohup venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 \
    > /tmp/lora-smart-led-strips-app-backend.log 2>&1 &
  disown
fi

exec "$APP_DIR/kiosk/start_kiosk.sh"
