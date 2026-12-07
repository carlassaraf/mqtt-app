# LoRa Smart LED Strips App

Touchscreen control app for the **LoRa Smart LED Strips** system. Runs on a
Raspberry Pi 4 in kiosk mode and turns the MQTT command protocol of the LED
strip installations into a button/slider interface: it sends numbered orders
to whole installations, shows the live log and unit status, and schedules
commands for a future date/time.

It is part of the [LoRa Smart LED Strips](https://github.com/carlassaraf/lora_smart_led_strips)
project (firmware, hardware and documentation), where it is included as a git
submodule under `app/`.

## Local development

```bash
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
cp config.example.json config.json   # edit mqtt host/topics
uvicorn app.main:app --reload
```

Open http://127.0.0.1:8000 -- works in a normal browser window, no Pi needed
to iterate on the UI. You'll need something publishing to the log topic and
subscribed to the command topic to see it fully come alive (or point it at a
real broker/device on your network).

## Documentation

| Document | Contents |
|---|---|
| [`docs/CONTEXT.md`](docs/CONTEXT.md) | Project context: stack, architecture, firmware 2.0 orders, known gaps |
| [`docs/DEVICE_PROTOCOL.md`](docs/DEVICE_PROTOCOL.md) | Command format, the `device_commands.json` profile, what the app deliberately does not do |
| [`docs/DEPLOY.md`](docs/DEPLOY.md) | Deploying to the Pi, systemd units, migrating devices from the old `led-kiosk` name |
| [`docs/LTE_FAILOVER.md`](docs/LTE_FAILOVER.md) | WiFi/LTE failover with the SIMCOM A7600 |
| [`docs/SCREEN_BUTTON.md`](docs/SCREEN_BUTTON.md) | GPIO button that blanks/wakes the display |

The MQTT contract the app implements is specified by the firmware, in the
main repository's [`docs/MQTT_GUIDE.md`](https://github.com/carlassaraf/lora_smart_led_strips/blob/main/docs/MQTT_GUIDE.md): topics, orders, JSON status
and the numbering rules the installation manager follows (§3.4).

## Repository layout

```
app/
  main.py            FastAPI app, mounts routes + static/templates
  config.py          loads config.json
  db.py              sqlite: logs, scheduled_commands, orders, installations tables
  manager.py          installation manager: validates, numbers and publishes orders
  mqtt_client.py      paho-mqtt wrapper: subscribe, route by topic, send orders, websocket fan-out
  device_state.py     what each installation shows + per-unit health
  legacy.py           firmware 1.x devices (the NQN column) until they're replaced
  scheduler.py        APScheduler wrapper, persisted via sqlite, re-arms on restart
  models.py            request/response pydantic models
  routes/
    commands.py        GET profile, POST send command / order
    installations.py   targets (installations + legacy devices), units table, maintenance (ROL/STA)
    legacy.py           firmware 1.x device state, manual STA
    logs.py             GET history, WS live tail
    schedule.py         CRUD for scheduled commands
  static/              vanilla JS + CSS frontend (no build step)
  templates/index.html
profiles/
  device_commands.json  <-- edit this to add/change LED effects & their params
kiosk/                  deployment on the Pi
  start_kiosk.sh          launches Chromium in kiosk mode
  launch_app.sh           starts the backend (if not already running) + start_kiosk.sh
  update_app.sh           git pull + restart backend + clear Chromium cache + relaunch
  lora-smart-led-strips-app-backend.service        systemd unit for the FastAPI app
  lora-smart-led-strips-app-browser.service        systemd unit for the kiosk browser
  lora-smart-led-strips-app-screen-button.service  systemd unit for the display button
  lora-smart-led-strips-app-launcher.desktop       one-click desktop icon that runs launch_app.sh
  network/                WiFi/LTE failover scripts (docs/LTE_FAILOVER.md)
  screen-button/          display on/off button daemon (docs/SCREEN_BUTTON.md)
docs/                   documentation (see above)
config.example.json     copy to config.json and fill in your broker details
```

## Not yet built (intentionally)

- **Moving the installation manager off the kiosk.** `app/manager.py` is the
  one place orders get numbered; it runs inside the kiosk app for now (one
  kiosk, one broker). Once a server exists it moves there and
  `mqtt_client.send_order()` calls it instead. Never run two numbering
  sources against the same installation (that includes the main repo's
  `firmware/tools/test_installation.py`).
- **Auth.** There's no login on the API/UI. Fine on an isolated kiosk device;
  add something before exposing this beyond localhost.
- **A7600 AT-command integration.** Connectivity is handled at the OS level
  (NetworkManager/ModemManager), not from within this app. The `/api/status`
  endpoint only reports MQTT connection state right now -- extend it if you
  want the UI to show WiFi vs LTE state too.
