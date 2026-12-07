# Deploying to the Raspberry Pi

Outline for a fresh Raspberry Pi 4. Related: [`LTE_FAILOVER.md`](LTE_FAILOVER.md)
(WiFi/LTE failover), [`SCREEN_BUTTON.md`](SCREEN_BUTTON.md) (display button).

1. `git clone` (or copy) this repo to `/home/pi4/lora-smart-led-strips-app`
   (the path the systemd units in `kiosk/` expect).
2. `python3 -m venv venv && venv/bin/pip install -r requirements.txt`
3. `cp config.example.json config.json` and fill in the real broker
   host/topics.
4. Set up WiFi/LTE failover at the OS level (NetworkManager + ModemManager
   for the A7600, WiFi as the lower-metric/preferred route) -- this app just
   reads connectivity status, it doesn't manage the interfaces itself.
5. Install the systemd units in `kiosk/` (`sudo cp kiosk/lora-smart-led-strips-app-*.service /etc/systemd/system/`)
   and enable them (`sudo systemctl enable --now lora-smart-led-strips-app-backend`, same for `-browser`).
6. Configure auto-login to a minimal desktop session (raspi-config) so
   Chromium has something to run in, and consider `systemctl mask
   getty@tty2` etc. plus an overlay/read-only root filesystem so the client
   can't corrupt the SD card by power-cycling mid-write.
7. Optional, for a one-click "just double-click it" experience for the client
   (starts the backend if it isn't already running, then opens the kiosk
   browser -- doesn't require the systemd services above to be installed):
   ```bash
   chmod +x kiosk/launch_app.sh kiosk/lora-smart-led-strips-app-launcher.desktop
   cp kiosk/lora-smart-led-strips-app-launcher.desktop ~/Desktop/           # icon on the desktop
   mkdir -p ~/.local/share/applications
   cp kiosk/lora-smart-led-strips-app-launcher.desktop ~/.local/share/applications/  # and/or the app menu
   ```
   Note: the `.desktop` file intentionally has no comment lines -- PCManFM
   (Raspberry Pi OS's file manager) rejects `.desktop` files with comments
   before `[Desktop Entry]` as "Invalid desktop entry file", stricter than
   the freedesktop spec technically requires. Keep it comment-free if you
   edit it.

## Devices deployed before the rename (`~/led-kiosk`)

The app used to be called "LED kiosk", with the repo cloned at
`~/led-kiosk` and the `led-kiosk-*` systemd units. Those devices keep
working after pulling this version, with no action needed:
`launch_app.sh` and `update_app.sh` find the repo from their own location,
and the message log keeps writing to `/var/log/led-kiosk` while the old
backend unit is installed.

To migrate one to the new names (optional, do it on site):

```bash
sudo systemctl disable --now led-kiosk-backend led-kiosk-browser led-kiosk-screen-button 2>/dev/null
sudo rm -f /etc/systemd/system/led-kiosk-*.service
mv ~/led-kiosk ~/lora-smart-led-strips-app
# the venv stores absolute paths: recreate it
cd ~/lora-smart-led-strips-app && rm -rf venv && python3 -m venv venv && venv/bin/pip install -r requirements.txt
# then reinstall the units and the desktop launcher from kiosk/ (steps above)
rm -f ~/Desktop/led-kiosk-launcher.desktop ~/.local/share/applications/led-kiosk-launcher.desktop
```

The unit files assume user `pi4` and `/home/pi4/lora-smart-led-strips-app`;
edit `User=` and the paths if the device differs.

