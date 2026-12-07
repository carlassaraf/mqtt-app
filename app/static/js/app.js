// LoRa Smart LED Strips App frontend. Vanilla JS on purpose -- one file, no build step,
// easy to tweak directly on the Pi if needed.
//
// Wire protocol reminder: each command is a single 3-letter code plus at
// most one value (number, hex color, or 0/1 toggle) -- never a list of
// params. The backend builds the final "FRM5"-style string; this file just
// collects one value per command and posts { command_id, value }.

let profile = null;

// ---------- tabs ----------
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

// ---------- numeric keypad ----------
// Chromium in kiosk mode doesn't pop up any on-screen keyboard for number
// inputs on this device, and every field in this app (frame/blink/rotation/
// brightness/hour/minute) is numeric anyway, so this covers the whole app
// without needing a system keyboard package. Delegated on document, so it
// applies to fields rendered later too (schedule form, time picker, etc).
const keypadBackdrop = document.createElement("div");
keypadBackdrop.className = "keypad-backdrop";
const keypad = document.createElement("div");
keypad.className = "keypad";
keypadBackdrop.appendChild(keypad);
document.body.appendChild(keypadBackdrop);

let keypadTarget = null;

function renderKeypad() {
  keypad.innerHTML = "";
  const readout = document.createElement("div");
  readout.className = "keypad-readout";
  readout.textContent = keypadTarget && keypadTarget.value !== "" ? keypadTarget.value : "0";
  keypad.appendChild(readout);

  const grid = document.createElement("div");
  grid.className = "keypad-grid";
  for (const key of ["7", "8", "9", "4", "5", "6", "1", "2", "3", "⌫", "0", "Listo"]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = key === "Listo" ? "keypad-key keypad-done" : "keypad-key";
    btn.textContent = key;
    btn.addEventListener("click", () => handleKeypadKey(key));
    grid.appendChild(btn);
  }
  keypad.appendChild(grid);
}

function handleKeypadKey(key) {
  if (!keypadTarget) return;
  if (key === "Listo") {
    closeKeypad();
    return;
  }
  if (key === "⌫") {
    keypadTarget.value = keypadTarget.value.slice(0, -1);
  } else {
    keypadTarget.value += key;
  }
  keypadTarget.dispatchEvent(new Event("input", { bubbles: true }));
  renderKeypad();
}

function closeKeypad() {
  if (keypadTarget) keypadTarget.dispatchEvent(new Event("change", { bubbles: true }));
  keypadBackdrop.classList.remove("open");
  keypadTarget = null;
}

keypadBackdrop.addEventListener("click", (e) => {
  if (e.target === keypadBackdrop) closeKeypad();
});

document.addEventListener("focusin", (e) => {
  if (!e.target.matches('input[type="number"]')) return;
  e.target.setAttribute("inputmode", "none"); // belt-and-suspenders: no OS keyboard even if one's ever configured
  keypadTarget = e.target;
  keypadTarget.value = ""; // fresh entry rather than appending after the existing/default value
  renderKeypad();
  keypadBackdrop.classList.add("open");
});

// ---------- target selector ----------
// Firmware 2.0 is addressed per installation: every order goes to all of its
// units at once (see config.json's installations). Devices still on firmware
// 1.x (config.json's legacy_devices, e.g. the NQN column) are listed too and
// take plain commands, one by one. Switching here changes what the whole app
// talks to: commands sent from any tab, new schedules, the values on the
// command cards and the Unidades tab.
let targets = []; // [{ target: "inst:1" | "legacy:nqn", kind, label, inst | id }]
let activeTarget = null;
let activeInst = null; // set while an installation is active
let activeLegacy = null; // set while a firmware 1.x device is active

function setActiveTarget(target) {
  activeTarget = target;
  const t = targets.find((x) => x.target === target);
  activeInst = t?.kind === "installation" ? t.inst : null;
  activeLegacy = t?.kind === "legacy" ? t.id : null;
  refreshCommandGlyphs();
  renderUnits();
  loadUnits();
  updateScheduleTarget();
}

async function loadInstallations() {
  const select = document.getElementById("installationSelect");
  try {
    const res = await fetch("/api/installations");
    const data = await res.json();
    targets = data.targets;
    select.innerHTML = "";
    for (const t of targets) {
      const opt = document.createElement("option");
      opt.value = t.target;
      opt.textContent = t.label;
      select.appendChild(opt);
    }
    select.value = data.active;
    select.dataset.current = data.active;
    setActiveTarget(data.active);
    loadSchedules(); // target names show on the schedules once there's more than one
  } catch {
    // backend not reachable yet -- leave the select empty, nothing to pick
  }
}

document.getElementById("installationSelect").addEventListener("change", async (e) => {
  const select = e.target;
  const previous = select.dataset.current;
  select.disabled = true;
  try {
    const res = await fetch("/api/installations/select", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: select.value }),
    });
    if (!res.ok) throw new Error();
    select.dataset.current = select.value;
    setActiveTarget(select.value);
  } catch {
    select.value = previous; // switch failed -- stay on the previous target
  }
  select.disabled = false;
});

// ---------- minimize app ----------
// Hides the Chromium window without killing it. Restoring happens outside
// this page entirely (double-click the desktop launcher icon -- see
// kiosk/launch_app.sh) since a button inside a hidden window is unreachable.
// No confirm() -- unlike close/update, this isn't destructive.
document.getElementById("minimizeAppBtn").addEventListener("click", async () => {
  await fetch("/api/system/minimize", { method: "POST" });
});

// ---------- close app ----------
// Chromium runs with --kiosk (no window chrome), so this button is the only
// way for the client to get back to the Pi's desktop.
document.getElementById("closeAppBtn").addEventListener("click", async () => {
  if (!confirm("¿Cerrar la aplicación?")) return;
  try {
    await fetch("/api/system/quit-browser", { method: "POST" });
  } catch {
    // the fetch itself may never resolve once the browser starts closing -- fine to ignore
  }
});

// ---------- update app ----------
// Runs kiosk/update_app.sh on the device (git pull, restart backend, clear
// Chromium's cache, relaunch). The backend fires it off detached and returns
// right away -- the script kills the very backend process handling this
// request partway through, so there's no meaningful response to wait for.
document.getElementById("updateAppBtn").addEventListener("click", async () => {
  if (!confirm("¿Buscar actualizaciones? Si hay novedades, se cerrará y reabrirá el navegador.")) return;
  try {
    await fetch("/api/system/update", { method: "POST" });
  } catch {
    // same as closeAppBtn -- the connection may drop before a response arrives
  }
});

// ---------- connectivity status ----------
const NETWORK_LABELS = { wifi: "WiFi", lte: "LTE", ethernet: "Ethernet" };

async function pollStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    document.getElementById("statusDot").classList.toggle("connected", data.mqtt_connected);
    const base = data.mqtt_connected ? "broker conectado" : "broker desconectado";
    const netLabel = NETWORK_LABELS[data.network_type];
    document.getElementById("statusText").textContent = netLabel ? `${base} · ${netLabel}` : base;
  } catch {
    document.getElementById("statusDot").classList.remove("connected");
    document.getElementById("statusText").textContent = "app sin conexión";
  }
}
setInterval(pollStatus, 4000);
pollStatus();

// ---------- clock ----------
function tickClock() {
  const now = new Date();
  document.getElementById("clock").textContent = now.toLocaleString("es-ES", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}
setInterval(tickClock, 1000);
tickClock();

// ---------- single-value field rendering (shared by command sheet + schedule form) ----------
// Returns { el, getValue } or null if the command takes no value at all
// (value_type "none" with no fixed_value -- e.g. INV, AUT, CLR).
function renderValueField(cmd) {
  if (cmd.fixed_value !== undefined) {
    const note = document.createElement("p");
    note.className = "meta";
    note.textContent = `Envía ${cmd.id}${cmd.fixed_value} -- no requiere valor.`;
    return { el: note, getValue: () => null }; // caller uses cmd.fixed_value directly, not this
  }

  if (cmd.value_type === "none") return null;

  const wrap = document.createElement("div");
  const label = document.createElement("label");
  label.textContent = cmd.unit ? `valor (${cmd.unit})` : "valor";
  wrap.appendChild(label);

  if (cmd.value_type === "slider") {
    const input = document.createElement("input");
    input.type = "range";
    input.min = cmd.min; input.max = cmd.max;
    input.value = cmd.default ?? cmd.min;
    const readout = document.createElement("span");
    readout.className = "meta";
    readout.textContent = input.value;
    input.addEventListener("input", () => (readout.textContent = input.value));
    wrap.appendChild(input);
    wrap.appendChild(readout);
    return { el: wrap, getValue: () => Number(input.value) };
  }

  if (cmd.value_type === "number") {
    const input = document.createElement("input");
    input.type = "number";
    if (cmd.min !== undefined) input.min = cmd.min;
    if (cmd.max !== undefined) input.max = cmd.max;
    input.value = cmd.default ?? cmd.min ?? 0;
    wrap.appendChild(input);
    if (cmd.note) {
      const note = document.createElement("span");
      note.className = "meta";
      note.textContent = cmd.note;
      wrap.appendChild(note);
    }
    return { el: wrap, getValue: () => Number(input.value) };
  }

  if (cmd.value_type === "hex_color") {
    const input = document.createElement("input");
    input.type = "color";
    input.value = cmd.default ?? "#ffffff";
    wrap.appendChild(input);
    // device wants hex WITHOUT '#' -- backend also strips it defensively,
    // but send it clean from here too
    return { el: wrap, getValue: () => input.value.replace("#", "") };
  }

  if (cmd.value_type === "hex_color_triple") {
    // SCL wants 3 back-to-back RRGGBB values (no separators, no '#'), one per strip.
    // Palette swatches instead of the native color wheel -- much easier to hit
    // accurately on a 7" touchscreen than dragging a hue/saturation picker.
    const defaults = cmd.defaults || ["#FFFFFF", "#FFFFFF", "#FFFFFF"];
    const palette = cmd.palette || defaults;
    const selected = defaults.map((d) => d.toUpperCase());

    defaults.forEach((_, i) => {
      const row = document.createElement("div");
      const rowLabel = document.createElement("label");
      rowLabel.textContent = `tira ${i + 1}`;
      row.appendChild(rowLabel);

      const swatchRow = document.createElement("div");
      swatchRow.className = "swatch-row";
      for (const color of palette) {
        const swatch = document.createElement("button");
        swatch.type = "button";
        swatch.className = "swatch";
        swatch.style.background = color;
        swatch.classList.toggle("selected", color.toUpperCase() === selected[i]);
        swatch.addEventListener("click", () => {
          selected[i] = color.toUpperCase();
          swatchRow.querySelectorAll(".swatch").forEach((el) => el.classList.remove("selected"));
          swatch.classList.add("selected");
        });
        swatchRow.appendChild(swatch);
      }
      row.appendChild(swatchRow);
      wrap.appendChild(row);
    });

    return {
      el: wrap,
      getValue: () => selected.map((c) => c.replace("#", "")).join("").toUpperCase(),
    };
  }

  if (cmd.value_type === "toggle") {
    const select = document.createElement("select");
    select.innerHTML = `<option value="1">Encendido (1)</option><option value="0">Apagado (0)</option>`;
    wrap.appendChild(select);
    return { el: wrap, getValue: () => Number(select.value) };
  }

  // Like "toggle" but with device-specific on/off wording instead of a raw
  // "Encendido (1)/Apagado (0)" choice.
  if (cmd.value_type === "on_off") {
    const select = document.createElement("select");
    select.innerHTML = `<option value="${cmd.on_value}">${cmd.on_label}</option><option value="${cmd.off_value}">${cmd.off_label}</option>`;
    wrap.appendChild(select);
    return { el: wrap, getValue: () => Number(select.value) };
  }

  // fallback: plain text
  const input = document.createElement("input");
  input.type = "text";
  wrap.appendChild(input);
  return { el: wrap, getValue: () => input.value };
}

// ---------- commands tab ----------
// Ping-pong (PPG/PPC/PPK) and three-strip color rotation (SCR/SCL) move
// entirely out of "Comandos" into their own "Comandos Especiales" tab.
// BLK/ROT are part of both modes too (see SCHEDULE_STATES.pingpong/
// stripcolor) but are also plain general-purpose commands, so they stay in
// "Comandos" AND get a duplicated card here -- same command definition from
// the profile, rendered a second time -- so the whole mode is manageable
// from one tab without losing BLK/ROT from the main one.
const SPECIAL_ONLY_COMMAND_IDS = ["PPG", "PPC", "PPK", "SCR", "SCL"];
const SPECIAL_SHARED_COMMAND_IDS = ["BLK", "ROT"];

function renderCommandGrid(gridId, commands) {
  const grid = document.getElementById(gridId);
  grid.innerHTML = "";
  for (const cmd of commands) {
    const card = document.createElement("div");
    card.className = "command-card";
    card.innerHTML = `<span class="command-glyph" data-command-id="${cmd.id}"></span><span>${cmd.label}</span>`;
    card.addEventListener("click", () => openCommandSheet(cmd));
    grid.appendChild(card);
  }
  refreshCommandGlyphs();
}

// Read-only sensor readings, shown as cards at the end of the "Comandos" grid.
// Same look as a command card, but not tappable -- there's no command behind
// them. For an installation they're taken from the first group master's
// status (see sensorReadings()), every unit's own readings being in the
// Unidades tab; a firmware 1.x device reports them in its STA reply, under
// these same ids.
// GPS is the exception: its card can be tapped, and opens the position of
// every group master (see openGpsSheet()).
const SENSOR_INDICATORS = [
  { id: "TMP", label: "Temperatura", value_type: "reading", unit: "°C", decimals: 1, read: (u) => u.aht_temp_c },
  { id: "HUM", label: "Humedad", value_type: "reading", unit: "%", decimals: 0, read: (u) => u.aht_hum },
  { id: "CUR", label: "Corriente", value_type: "reading", unit: "A", decimals: 2,
    read: (u) => (u.power_ma == null ? null : u.power_ma / 1000) },
  { id: "GPS", label: "GPS", value_type: "gps", read: (u) => u.gps, onTap: () => openGpsSheet() },
];

function renderIndicatorCards(gridId) {
  const grid = document.getElementById(gridId);
  for (const indicator of SENSOR_INDICATORS) {
    const card = document.createElement("div");
    card.className = indicator.onTap ? "command-card" : "command-card indicator-card";
    card.innerHTML = `<span class="command-glyph" data-command-id="${indicator.id}"></span><span>${indicator.label}</span>`;
    if (indicator.onTap) card.addEventListener("click", indicator.onTap);
    grid.appendChild(card);
  }
  refreshCommandGlyphs();
}

// ---------- GPS ----------
// Each group master has a NEO-6M. Its status reports the last GPS check
// ("fix" / "no_fix" / "absent"), the satellites in use and the latest
// position; its hello carries the same lat/lon and is republished when the
// position moves (first fix, or more than ~50 m). lat/lon stay null until the
// first fix since boot, and keep the last known position after losing it.
const GPS_STATES = {
  fix: { glyph: "FIX", cls: "on", text: "Con señal" },
  no_fix: { glyph: "SIN FIX", cls: "warn", text: "Sin señal" },
  absent: { glyph: "SIN GPS", cls: "off", text: "Módulo GPS no detectado" },
};

function masterGps(group) {
  const master = group.units.find((u) => u.unit === 0) || {};
  const lat = master.lat ?? group.hello?.lat ?? null;
  const lon = master.lon ?? group.hello?.lon ?? null;
  return {
    state: master.gps ?? null,
    sats: master.gps_sats ?? null,
    lat: lat == null ? null : Number(lat),
    lon: lon == null ? null : Number(lon),
    online: master.online !== false && group.online !== false,
    updatedAt: master.updated_at ?? null,
  };
}

let gpsSheetOpen = false;

function renderGpsSheet() {
  const sheet = document.getElementById("sheet");
  sheet.innerHTML = "";

  const closeRow = el("div", "close-row");
  const closeBtn = el("button");
  closeBtn.setAttribute("aria-label", "Cerrar");
  closeBtn.innerHTML = "&times;";
  closeBtn.addEventListener("click", closeSheet);
  closeRow.appendChild(closeBtn);
  sheet.appendChild(closeRow);
  sheet.appendChild(el("h2", "", "Ubicación GPS"));

  if (activeLegacy !== null) {
    sheet.appendChild(el("p", "upcoming-empty", "Los equipos con firmware 1.x no reportan GPS."));
    return;
  }
  const groups = unitsByInst[activeInst]?.groups || [];
  if (groups.length === 0) {
    sheet.appendChild(el("p", "upcoming-empty", "Sin reportes todavía."));
    return;
  }

  for (const g of groups) {
    const gps = masterGps(g);
    const box = el("section", "gps-group");
    const header = el("div", "unit-group-header");
    header.appendChild(el("h3", "", `Grupo ${g.group}`));
    if (!gps.online) header.appendChild(el("span", "unit-badge bad", "maestro desconectado"));
    box.appendChild(header);

    const rows = el("dl", "gps-rows");
    let mapBtn = null;
    const add = (label, value, cls = "") => {
      rows.appendChild(el("dt", "", label));
      rows.appendChild(el("dd", cls, value));
    };
    const st = GPS_STATES[gps.state];
    if (st) {
      const sats = gps.state === "absent" || gps.sats == null ? "" : ` · ${gps.sats} satélites`;
      add("Estado", `${st.text}${sats}`, `gps-${st.cls}`);
    } else {
      add("Estado", "Sin datos", "gps-off");
    }
    if (gps.lat == null || gps.lon == null) {
      add("Posición", gps.state === "absent" ? "—" : "Esperando la primera señal", "gps-off");
    } else {
      add("Latitud", gps.lat.toFixed(6));
      add("Longitud", gps.lon.toFixed(6));
      if (gps.state !== "fix") add("", "Última posición conocida", "gps-off");
      mapBtn = el("button", "unit-action gps-map-btn", "Ver en el mapa");
      mapBtn.type = "button";
      const { lat, lon } = gps;
      mapBtn.addEventListener("click", () => openMap(`Grupo ${g.group}`, lat, lon));
    }
    if (gps.updatedAt) add("Actualizado", new Date(gps.updatedAt * 1000).toLocaleTimeString());
    const body = el("div", "gps-body");
    body.appendChild(rows);
    if (mapBtn) body.appendChild(mapBtn);
    box.appendChild(body);
    sheet.appendChild(box);
  }
}

// The kiosk's Chromium runs with --kiosk: a link to Google Maps would open a
// full-screen window with no way back. The map opens in an overlay over the
// app instead, and the iframe is sandboxed without allow-popups /
// allow-top-navigation, so the links inside the map ("Ver mapa más grande",
// …) can't open windows or navigate the kiosk away. Needs internet access.
function openMap(title, lat, lon) {
  const overlay = el("div", "map-overlay");
  const bar = el("div", "map-bar");
  bar.appendChild(el("span", "map-title", `${title} · ${lat.toFixed(6)}, ${lon.toFixed(6)}`));
  const closeBtn = el("button", "icon-btn close-app-btn", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Cerrar mapa");
  closeBtn.addEventListener("click", () => overlay.remove());
  bar.appendChild(closeBtn);
  overlay.appendChild(bar);

  const frame = el("iframe", "map-frame");
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.setAttribute("referrerpolicy", "no-referrer-when-downgrade");
  frame.title = `Mapa: ${title}`;
  frame.src = `https://maps.google.com/maps?q=${lat},${lon}&z=17&hl=es&output=embed`;
  overlay.appendChild(frame);
  document.body.appendChild(overlay);
}

function openGpsSheet() {
  gpsSheetOpen = true;
  renderGpsSheet();
  document.getElementById("sheetBackdrop").classList.add("open");
}

// ---------- last-known values on the command cards ----------
// The backend tracks what each installation shows (app/device_state.py),
// following from the orders sent: every unit applies the same orders, so
// they all show the same thing. For a firmware 1.x device (app/legacy.py)
// it's assumed from the commands sent and overwritten by its STA replies.
// Cards show that value in place of the letter (AUT/INV show ON/OFF for
// automatic mode / inverted rotation); the letter stays for anything not
// known yet.
let installationStates = {}; // inst -> { command id -> value }
let legacyStates = {}; // legacy device id -> { command id -> value }
let unitsByInst = {}; // inst -> units snapshot from /api/installations/{inst}/units

async function loadInstallationStates() {
  try {
    const [inst, legacy] = await Promise.all([
      fetch("/api/installations/state").then((r) => r.json()),
      fetch("/api/legacy/state").then((r) => r.json()),
    ]);
    installationStates = inst;
    legacyStates = legacy;
    refreshCommandGlyphs();
  } catch {
    // backend not reachable yet -- cards keep their letters
  }
}

// The unit the sensor cards read from: the master (unit 0) of the lowest
// group, falling back to any unit that reported at all.
function referenceUnit(inst) {
  const groups = unitsByInst[inst]?.groups || [];
  for (const g of groups) {
    const master = g.units.find((u) => u.unit === 0);
    if (master) return master;
  }
  return groups.flatMap((g) => g.units)[0] || null;
}

function sensorReadings(inst) {
  const unit = referenceUnit(inst);
  if (!unit || unit.online === false) return {};
  return Object.fromEntries(SENSOR_INDICATORS.map((i) => [i.id, i.read(unit)]));
}

function renderGlyph(glyph, cmd, value) {
  glyph.textContent = "";
  glyph.style.background = "";
  glyph.className = "command-glyph";
  if (value === undefined || value === null) {
    glyph.textContent = cmd.id[0];
    return;
  }
  glyph.classList.add("has-value");
  if (cmd.value_type === "hex_color") {
    glyph.classList.add("color-value");
    glyph.style.background = `#${value}`;
  } else if (cmd.value_type === "hex_color_triple") {
    // SCL: one pie slice per strip, in strip order
    const [a, b, c] = String(value).match(/.{6}/g) || [];
    glyph.classList.add("color-value");
    glyph.style.background = `conic-gradient(#${a} 0 120deg, #${b} 120deg 240deg, #${c} 240deg)`;
  } else if (cmd.value_type === "gps") {
    const st = GPS_STATES[value];
    if (!st) {
      glyph.classList.remove("has-value");
      glyph.textContent = cmd.id[0];
      return;
    }
    glyph.textContent = st.glyph;
    glyph.classList.add(st.glyph.length > 3 ? "xsmall" : "small", st.cls);
  } else if (cmd.value_type === "reading") {
    glyph.textContent = `${Number(value).toFixed(cmd.decimals)}${cmd.unit}`;
    glyph.classList.add("small");
  } else if (cmd.value_type === "toggle" || cmd.value_type === "on_off" || cmd.value_type === "none") {
    // "none" only ever has a value for AUT (automatic mode active) and INV
    // (rotation inverted)
    const on = Number(value) === (cmd.on_value ?? 1);
    glyph.textContent = on ? "ON" : "OFF";
    glyph.classList.add("small", on ? "on" : "off");
  } else {
    const text = `${value}${cmd.unit === "%" ? "%" : ""}`;
    glyph.textContent = text;
    if (text.length > 3) glyph.classList.add("small");
  }
}

function refreshCommandGlyphs() {
  if (!profile) return;
  const state = activeLegacy !== null
    ? legacyStates[activeLegacy] || {}
    : { ...(installationStates[activeInst] || {}), ...sensorReadings(activeInst) };
  for (const glyph of document.querySelectorAll(".command-glyph[data-command-id]")) {
    const id = glyph.dataset.commandId;
    const cmd = getCmd(id) || SENSOR_INDICATORS.find((i) => i.id === id);
    if (cmd) renderGlyph(glyph, cmd, state[cmd.id]);
  }
}

async function loadProfile() {
  const res = await fetch("/api/commands");
  profile = await res.json();
  renderCommandGrid("commandGrid", profile.commands.filter((c) => !SPECIAL_ONLY_COMMAND_IDS.includes(c.id)));
  renderIndicatorCards("commandGrid");
  renderCommandGrid(
    "specialCommandGrid",
    profile.commands.filter(
      (c) => SPECIAL_ONLY_COMMAND_IDS.includes(c.id) || SPECIAL_SHARED_COMMAND_IDS.includes(c.id)
    )
  );
  renderPresetGrid();
  renderScheduleForm();
}

// ---------- quick color presets ----------
// Shortcuts for the columns' 3 solid colors, each in "fijo" (steady) or
// "intermitente" (1s blink) variants. These don't map to a single device
// command, so they can't live in device_commands.json like the cards above --
// each one fires the same short sequence SCHEDULE_STATES.frame uses (AUT
// first, to clear whatever ping-pong/strip-color mode the device was left
// in, since only AUT clears those -- see the comment above SCHEDULE_STATES),
// just sent immediately instead of scheduled.
const COLOR_PRESETS = [
  { label: "Rojo Fijo", color: "rojo", frame: 4, blink: 0 },
  { label: "Rojo Intermitente", color: "rojo", frame: 4, blink: 1000 },
  { label: "Amarillo Fijo", color: "amarillo", frame: 22, blink: 0 },
  { label: "Amarillo Intermitente", color: "amarillo", frame: 22, blink: 1000 },
  { label: "Verde Fijo", color: "verde", frame: 5, blink: 0 },
  { label: "Verde Intermitente", color: "verde", frame: 5, blink: 1000 },
].map((p) => ({
  label: p.label,
  dotClass: `preset-${p.color}${p.blink ? " blink" : ""}`,
  commands: [
    { command_id: "AUT" },
    { command_id: "FRM", value: p.frame },
    { command_id: "BLK", value: p.blink },
    { command_id: "ROT", value: 0 },
  ],
}));

// CLR is a single command with no value and no bundled AUT/FRM/BLK/ROT
// -- unlike the color presets above, so it doesn't fit COLOR_PRESETS's
// frame/blink shape and is appended here as its own entry instead. It's not
// in device_commands.json either, since (like the presets) it's only ever
// fired from this quick list, never from a command sheet needing a value.
const QUICK_PRESETS = [
  ...COLOR_PRESETS,
  { label: "Restaurar", glyphChar: "↺", commands: [{ command_id: "CLR" }] },
];

// A preset's commands go out as one order: every unit applies them together,
// at the same instant, so no pacing between them is needed.
async function sendOrder(commands) {
  const res = await fetch("/api/commands/order", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      commands: commands.map(({ command_id, value }) => ({ command_id, value: value ?? null })),
    }),
  });
  return res.ok;
}

function renderPresetGrid() {
  const grid = document.getElementById("presetCommandGrid");
  grid.innerHTML = "";
  for (const preset of QUICK_PRESETS) {
    const card = document.createElement("div");
    card.className = "command-card";
    const glyph = document.createElement("span");
    glyph.className = "command-glyph";
    if (preset.dotClass) {
      glyph.classList.add("preset-glyph", ...preset.dotClass.split(" "));
    } else {
      glyph.textContent = preset.glyphChar || preset.label[0];
    }
    const text = document.createElement("span");
    text.textContent = preset.label;
    card.appendChild(glyph);
    card.appendChild(text);

    card.addEventListener("click", async () => {
      if (card.classList.contains("sending")) return;
      card.classList.remove("sent", "error");
      card.classList.add("sending");
      let ok = false;
      try {
        ok = await sendOrder(preset.commands);
      } catch {
        ok = false;
      }
      card.classList.remove("sending");
      card.classList.add(ok ? "sent" : "error");
      setTimeout(() => card.classList.remove("sent", "error"), 800);
    });

    grid.appendChild(card);
  }
}

function closeSheet() {
  gpsSheetOpen = false;
  document.getElementById("sheetBackdrop").classList.remove("open");
}

function openCommandSheet(cmd) {
  gpsSheetOpen = false;
  const backdrop = document.getElementById("sheetBackdrop");
  const sheet = document.getElementById("sheet");
  sheet.innerHTML = "";

  const closeRow = document.createElement("div");
  closeRow.className = "close-row";
  closeRow.innerHTML = `<button aria-label="Cerrar">&times;</button>`;
  closeRow.querySelector("button").addEventListener("click", closeSheet);
  sheet.appendChild(closeRow);

  const h2 = document.createElement("h2");
  h2.textContent = cmd.label;
  sheet.appendChild(h2);

  const code = document.createElement("p");
  code.className = "meta";
  code.textContent = `Código de comando: ${cmd.id}`;
  sheet.appendChild(code);

  const field = renderValueField(cmd);
  if (field) sheet.appendChild(field.el);

  const sendBtn = document.createElement("button");
  sendBtn.className = "primary";
  sendBtn.textContent = "Enviar comando";

  const errorMsg = document.createElement("p");
  errorMsg.className = "meta send-error";
  errorMsg.style.display = "none";

  sendBtn.addEventListener("click", async () => {
    if (cmd.confirm && !confirm(cmd.confirm_text || "¿Estás seguro?")) return;

    const value = cmd.fixed_value !== undefined
      ? cmd.fixed_value
      : (field ? field.getValue() : null);

    sendBtn.disabled = true;
    sendBtn.textContent = "Enviando…";
    errorMsg.style.display = "none";
    try {
      const res = await fetch("/api/commands/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command_id: cmd.id, value }),
      });
      if (res.ok) {
        sendBtn.textContent = "Enviado";
        setTimeout(closeSheet, 600);
        return;
      }
      const data = await res.json().catch(() => null);
      errorMsg.textContent = data?.detail || "No se pudo enviar el comando.";
    } catch {
      errorMsg.textContent = "No se pudo conectar con el servidor.";
    }
    errorMsg.style.display = "";
    sendBtn.disabled = false;
    sendBtn.textContent = "Enviar comando";
  });
  sheet.appendChild(sendBtn);
  sheet.appendChild(errorMsg);

  backdrop.classList.add("open");
}
document.getElementById("sheetBackdrop").addEventListener("click", (e) => {
  if (e.target.id === "sheetBackdrop") closeSheet();
});

// ---------- log tab ----------
function appendLogLine(msg) {
  const view = document.getElementById("logView");
  const line = document.createElement("div");
  line.className = "log-line";
  const ts = new Date().toLocaleTimeString();
  line.innerHTML = `<span class="ts">${ts}</span><span class="topic">${msg.topic}</span><span class="payload"></span>`;
  line.querySelector(".payload").textContent = msg.payload; // textContent, not innerHTML: payload is untrusted device data
  view.insertBefore(line, view.firstChild); // newest on top
  view.scrollTop = 0;
}

// ---------- toasts: pop up when a scheduled program fires ----------
const TOAST_AUTO_DISMISS_MS = 6000;

function showToast({ label, status }) {
  const stack = document.getElementById("toastStack");
  const toast = document.createElement("div");
  const ok = status !== "failed";
  toast.className = ok ? "toast" : "toast error";

  const dot = document.createElement("span");
  dot.className = "toast-dot";
  toast.appendChild(dot);

  const text = document.createElement("div");
  text.className = "toast-text";
  const title = document.createElement("div");
  title.className = "toast-title";
  title.textContent = ok ? "Programa activado" : "El programa no se pudo activar";
  const sub = document.createElement("div");
  sub.className = "toast-label";
  sub.textContent = label;
  text.appendChild(title);
  text.appendChild(sub);
  toast.appendChild(text);

  function dismiss() {
    if (!toast.isConnected) return;
    toast.classList.add("leaving");
    setTimeout(() => toast.remove(), 200);
  }
  toast.addEventListener("click", dismiss); // tap to dismiss early
  setTimeout(dismiss, TOAST_AUTO_DISMISS_MS);

  stack.appendChild(toast);
}

function connectLogSocket() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws/logs`);
  // (Re)fetch the card values and units on every (re)connect -- any pushes
  // sent while the socket was down were missed.
  ws.onopen = () => {
    loadInstallationStates();
    loadUnits();
  };
  ws.onmessage = (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.type === "installation_state") {
      installationStates[msg.inst] = msg.state;
      refreshCommandGlyphs();
      return;
    }
    if (msg.type === "legacy_state") {
      legacyStates[msg.id] = msg.state;
      refreshCommandGlyphs();
      return;
    }
    if (msg.type === "units") {
      unitsByInst[msg.inst] = msg;
      if (msg.inst === activeInst) {
        renderUnits();
        if (gpsSheetOpen) renderGpsSheet();
      }
      refreshCommandGlyphs();
      return;
    }
    if (msg.type === "schedule_fired") {
      showToast(msg);
      loadSchedules(); // the fired row just left "pending" -- reflect that without waiting for the 15s poll
      return;
    }
    appendLogLine(msg);
  };
  ws.onclose = () => setTimeout(connectLogSocket, 2000); // simple reconnect
}

// ---------- schedule tab: trigger a whole visual "state" at a future time ----------
// Unlike the Comandos tab (one raw command at a time), this bundles several
// commands that together define one coherent state. Every state leads with
// AUT to clear whichever mode the device was previously left in -- PPG1/SCR1
// don't clear each other or a paused frame, only AUT does (see the firmware's
// ARCHITECTURE.md Â§4.1/Â§4.1.1/Â§4.1.2) -- otherwise a scheduled "frame" state
// could still render as ping-pong if that mode was left on from an earlier
// manual command. NET/STA/AUT/CON/DIS aren't states, so they're not offered here.
// Each state goes out as one order when it fires (see scheduler.py).
function getCmd(id) {
  return profile.commands.find((c) => c.id === id);
}

function appendField(container, cmd) {
  const field = renderValueField(cmd);
  // renderValueField's own label just says "valor"/"valor (ms)" -- fine when a
  // single command sheet already shows the command name as its title, but here
  // several fields stack together (e.g. BLK and ROT both being "valor (ms)"
  // made them indistinguishable), so relabel with the command's own name instead.
  const label = field.el.querySelector("label");
  if (label) label.textContent = cmd.unit ? `${cmd.label} (${cmd.unit})` : cmd.label;
  container.appendChild(field.el);
  return field;
}

const SCHEDULE_STATES = {
  frame: {
    label: "Escena",
    fields(container) {
      const frm = appendField(container, getCmd("FRM"));

      const invRow = document.createElement("div");
      invRow.className = "checkbox-row";
      const invLabel = document.createElement("label");
      invLabel.textContent = "Invertir dirección de rotación";
      const invCheckbox = document.createElement("input");
      invCheckbox.type = "checkbox";
      invRow.appendChild(invLabel);
      invRow.appendChild(invCheckbox);
      container.appendChild(invRow);

      const blk = appendField(container, getCmd("BLK"));
      const rot = appendField(container, getCmd("ROT"));

      return () => {
        const frame = frm.getValue();
        const commands = [{ command_id: "AUT" }, { command_id: "FRM", value: frame }];
        if (invCheckbox.checked) commands.push({ command_id: "INV" });
        commands.push({ command_id: "BLK", value: blk.getValue() });
        commands.push({ command_id: "ROT", value: rot.getValue() });
        return { commands, label: `Escena ${frame}${invCheckbox.checked ? " (invertido)" : ""}` };
      };
    },
  },
  pingpong: {
    label: "Ping-pong",
    fields(container) {
      const ppc = appendField(container, getCmd("PPC"));
      const ppk = appendField(container, getCmd("PPK"));
      const rot = appendField(container, getCmd("ROT"));
      const bri = appendField(container, getCmd("BRI"));
      const blk = appendField(container, getCmd("BLK"));

      return () => ({
        commands: [
          { command_id: "AUT" },
          { command_id: "PPG", value: 1 },
          { command_id: "PPC", value: ppc.getValue() },
          { command_id: "PPK", value: ppk.getValue() },
          { command_id: "ROT", value: rot.getValue() },
          { command_id: "BRI", value: bri.getValue() },
          { command_id: "BLK", value: blk.getValue() },
        ],
        label: "Ping-pong",
      });
    },
  },
  stripcolor: {
    label: "Rotación de color por tira",
    fields(container) {
      const scl = appendField(container, getCmd("SCL"));
      const rot = appendField(container, getCmd("ROT"));
      const bri = appendField(container, getCmd("BRI"));
      const blk = appendField(container, getCmd("BLK"));

      return () => ({
        commands: [
          { command_id: "AUT" },
          { command_id: "SCR", value: 1 },
          { command_id: "SCL", value: scl.getValue() },
          { command_id: "ROT", value: rot.getValue() },
          { command_id: "BRI", value: bri.getValue() },
          { command_id: "BLK", value: blk.getValue() },
        ],
        label: "Rotación de color por tira",
      });
    },
  },
  out: {
    label: "Luminaria",
    // Unlike the states above, OUT is unrelated to frame_mngr (a separate
    // status LED, not the RGB strips) -- it's not paused/resumed by AUT and
    // doesn't interact with any other mode, so this is the one state that's
    // just its own single command, no AUT/BRI/BLK/ROT bundled in.
    fields(container) {
      const cmd = getCmd("OUT");
      const out = appendField(container, cmd);

      return () => {
        const value = out.getValue();
        return {
          commands: [{ command_id: "OUT", value }],
          label: `Luminaria ${value === cmd.on_value ? "encendida" : "apagada"}`,
        };
      };
    },
  },
};

// ---------- custom date/time picker ----------
// A native <input type="datetime-local">'s pop-up calendar is rendered by the
// browser itself (not page content), so it can't be resized via CSS -- it stays
// small regardless of how big we make the input field. This builds an
// equivalent widget entirely out of our own touch-sized elements instead.
const MESES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];
const DIAS_SEMANA = ["Lu", "Ma", "Mi", "Ju", "Vi", "Sa", "Do"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function createDateTimePicker() {
  const now = new Date();
  // Default to "an hour from now" (via a real Date add, so a near-midnight
  // default correctly rolls over into tomorrow) and pre-select that day --
  // otherwise the "Programar estado" button had nothing to submit until the
  // user explicitly tapped a day, and silently did nothing when they didn't.
  const defaultDt = new Date(now.getTime() + 60 * 60 * 1000);
  let viewYear = defaultDt.getFullYear();
  let viewMonth = defaultDt.getMonth();
  let selectedDay = { year: defaultDt.getFullYear(), month: defaultDt.getMonth(), day: defaultDt.getDate() };
  let hour = defaultDt.getHours();
  let minute = 0;

  const el = document.createElement("div");
  el.className = "datetime-picker";

  const header = document.createElement("div");
  header.className = "cal-header";
  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "cal-nav";
  prevBtn.textContent = "‹";
  const title = document.createElement("span");
  title.className = "cal-title";
  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "cal-nav";
  nextBtn.textContent = "›";
  header.appendChild(prevBtn);
  header.appendChild(title);
  header.appendChild(nextBtn);
  el.appendChild(header);

  const weekdays = document.createElement("div");
  weekdays.className = "cal-weekdays";
  for (const d of DIAS_SEMANA) {
    const s = document.createElement("span");
    s.textContent = d;
    weekdays.appendChild(s);
  }
  el.appendChild(weekdays);

  const grid = document.createElement("div");
  grid.className = "cal-grid";
  el.appendChild(grid);

  const timeRow = document.createElement("div");
  timeRow.className = "time-row";
  const timeLabel = document.createElement("label");
  timeLabel.textContent = "hora";
  const timeInputs = document.createElement("div");
  timeInputs.className = "time-inputs";
  const hhInput = document.createElement("input");
  hhInput.type = "number";
  hhInput.min = 0;
  hhInput.max = 23;
  const sep = document.createElement("span");
  sep.textContent = ":";
  const mmInput = document.createElement("input");
  mmInput.type = "number";
  mmInput.min = 0;
  mmInput.max = 59;
  timeInputs.appendChild(hhInput);
  timeInputs.appendChild(sep);
  timeInputs.appendChild(mmInput);
  timeRow.appendChild(timeLabel);
  timeRow.appendChild(timeInputs);
  el.appendChild(timeRow);

  function isBeforeCurrentMonth(y, m) {
    return y < now.getFullYear() || (y === now.getFullYear() && m < now.getMonth());
  }

  function renderGrid() {
    grid.innerHTML = "";
    const offset = (new Date(viewYear, viewMonth, 1).getDay() + 6) % 7; // Monday-first
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const todayY = now.getFullYear(), todayM = now.getMonth(), todayD = now.getDate();

    for (let i = 0; i < offset; i++) {
      const empty = document.createElement("span");
      empty.className = "cal-day empty";
      grid.appendChild(empty);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cal-day";
      btn.textContent = day;

      const isPast = viewYear < todayY
        || (viewYear === todayY && viewMonth < todayM)
        || (viewYear === todayY && viewMonth === todayM && day < todayD);
      if (isPast) btn.disabled = true;

      if (viewYear === todayY && viewMonth === todayM && day === todayD) {
        btn.classList.add("today");
      }
      if (selectedDay && selectedDay.year === viewYear && selectedDay.month === viewMonth && selectedDay.day === day) {
        btn.classList.add("selected");
      }

      btn.addEventListener("click", () => {
        selectedDay = { year: viewYear, month: viewMonth, day };
        renderGrid();
      });
      grid.appendChild(btn);
    }
  }

  function renderCalendar() {
    title.textContent = `${MESES[viewMonth][0].toUpperCase()}${MESES[viewMonth].slice(1)} ${viewYear}`;
    const prev = viewMonth === 0 ? { y: viewYear - 1, m: 11 } : { y: viewYear, m: viewMonth - 1 };
    prevBtn.disabled = isBeforeCurrentMonth(prev.y, prev.m);
    renderGrid();
  }

  prevBtn.addEventListener("click", () => {
    if (prevBtn.disabled) return;
    if (viewMonth === 0) { viewMonth = 11; viewYear -= 1; } else { viewMonth -= 1; }
    renderCalendar();
  });
  nextBtn.addEventListener("click", () => {
    if (viewMonth === 11) { viewMonth = 0; viewYear += 1; } else { viewMonth += 1; }
    renderCalendar();
  });

  hhInput.value = pad2(hour);
  mmInput.value = pad2(minute);
  hhInput.addEventListener("change", () => {
    hour = Math.max(0, Math.min(23, Number(hhInput.value) || 0));
    hhInput.value = pad2(hour);
  });
  mmInput.addEventListener("change", () => {
    minute = Math.max(0, Math.min(59, Number(mmInput.value) || 0));
    mmInput.value = pad2(minute);
  });

  renderCalendar();

  return {
    el,
    getValue() {
      if (!selectedDay) return null;
      return `${selectedDay.year}-${pad2(selectedDay.month + 1)}-${pad2(selectedDay.day)}T${pad2(hour)}:${pad2(minute)}`;
    },
  };
}

function renderScheduleForm() {
  const form = document.getElementById("scheduleForm");
  form.innerHTML = "";

  const typeLabel = document.createElement("label");
  typeLabel.textContent = "tipo de estado";
  form.appendChild(typeLabel);

  const typeSelect = document.createElement("select");
  for (const [key, def] of Object.entries(SCHEDULE_STATES)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = def.label;
    typeSelect.appendChild(opt);
  }
  form.appendChild(typeSelect);

  const fieldContainer = document.createElement("div");
  form.appendChild(fieldContainer);

  let collect = null;
  function renderFields() {
    fieldContainer.innerHTML = "";
    collect = SCHEDULE_STATES[typeSelect.value].fields(fieldContainer);
  }
  typeSelect.addEventListener("change", renderFields);
  renderFields();

  const dtLabel = document.createElement("label");
  dtLabel.textContent = "ejecutar el";
  form.appendChild(dtLabel);
  const picker = createDateTimePicker();
  form.appendChild(picker.el);

  const targetNote = document.createElement("p");
  targetNote.className = "schedule-target";
  targetNote.id = "scheduleTarget";
  form.appendChild(targetNote);
  updateScheduleTarget();

  const addBtn = document.createElement("button");
  addBtn.className = "primary";
  addBtn.textContent = "Programar estado";
  addBtn.addEventListener("click", async () => {
    const runAt = picker.getValue();
    if (!runAt) return;
    const { commands, label } = collect();
    addBtn.disabled = true;
    try {
      const res = await fetch("/api/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, commands, run_at: runAt }),
      });
      addBtn.textContent = res.ok ? "Programado" : "Error";
    } catch {
      addBtn.textContent = "Error";
    }
    loadSchedules();
    setTimeout(() => {
      addBtn.disabled = false;
      addBtn.textContent = "Programar estado";
    }, 1200);
  });
  form.appendChild(addBtn);
}

// A schedule fires on the target that was active when it was created.
function updateScheduleTarget() {
  const note = document.getElementById("scheduleTarget");
  if (!note) return;
  const t = targets.find((x) => x.target === activeTarget);
  note.textContent = t && targets.length > 1 ? `Se programa para: ${t.label}` : "";
}

// Which target a schedule is for -- only worth saying when there's a choice.
function scheduleTargetLabel(row) {
  if (targets.length <= 1) return "";
  return row.target_label || (row.target ? "destino ya no configurado" : "destino activo al ejecutarse");
}

async function loadSchedules() {
  const res = await fetch("/api/schedule");
  const rows = await res.json();
  const list = document.getElementById("scheduleList");
  list.innerHTML = "";
  for (const row of rows) {
    const item = document.createElement("div");
    item.className = "schedule-item";
    const when = new Date(row.run_at * 1000).toLocaleString();
    const target = scheduleTargetLabel(row);
    item.innerHTML = `
      <div>
        <div>${row.label}</div>
        <div class="meta"></div>
      </div>
      <button class="btn-cancel">Cancelar</button>`;
    item.querySelector(".meta").textContent = [when, target, row.status].filter(Boolean).join(" · ");
    item.querySelector(".btn-cancel").addEventListener("click", async () => {
      await fetch(`/api/schedule/${row.id}`, { method: "DELETE" });
      loadSchedules();
    });
    list.appendChild(item);
  }
  renderUpcoming(rows);
}

// Glance at the next pending events on the main tab -- only room for a couple
// below the command grid; tapping one opens the full Eventos Pendientes tab.
const UPCOMING_MAX = 2;

function formatUpcomingWhen(date) {
  const time = date.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return `hoy ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `mañana ${time}`;
  return `${date.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit" })} ${time}`;
}

function renderUpcoming(rows) {
  const list = document.getElementById("upcomingList");
  list.innerHTML = "";
  const extra = rows.length - UPCOMING_MAX;
  document.getElementById("upcomingHeading").textContent =
    extra > 0 ? `Próximos eventos (+${extra} más)` : "Próximos eventos";
  if (rows.length === 0) {
    const empty = document.createElement("p");
    empty.className = "upcoming-empty";
    empty.textContent = "Sin eventos programados";
    list.appendChild(empty);
    return;
  }
  for (const row of rows.slice(0, UPCOMING_MAX)) {
    const item = document.createElement("div");
    item.className = "upcoming-item";
    const label = document.createElement("span");
    label.className = "upcoming-label";
    const target = scheduleTargetLabel(row);
    label.textContent = target ? `${row.label} · ${target}` : row.label;
    const when = document.createElement("span");
    when.className = "upcoming-when";
    when.textContent = formatUpcomingWhen(new Date(row.run_at * 1000));
    item.append(label, when);
    item.addEventListener("click", () => document.querySelector('.tab[data-tab="pending"]').click());
    list.appendChild(item);
  }
}

// ---------- units tab ----------
// One row per (group, unit), from the retained JSON status each unit
// publishes (every minute, and on request). "Actualizar unidades" sends a
// roll call (ROL) to every group master; each row's STA asks one unit.
const WEAK_SIGNAL_DBM = -110; // below this the radio link is worth a look

async function loadUnits() {
  if (activeInst === null) return;
  try {
    const res = await fetch(`/api/installations/${activeInst}/units`);
    if (!res.ok) return;
    unitsByInst[activeInst] = await res.json();
    renderUnits();
    refreshCommandGlyphs();
  } catch {
    // backend not reachable yet -- keep whatever is shown
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // device data is untrusted: never innerHTML
  return node;
}

// Same sending -> sent/error flash the command cards use, on any button.
async function runButton(btn, action) {
  if (btn.classList.contains("sending")) return;
  btn.classList.remove("sent", "error");
  btn.classList.add("sending");
  let ok = false;
  try {
    ok = await action();
  } catch {
    ok = false;
  }
  btn.classList.remove("sending");
  btn.classList.add(ok ? "sent" : "error");
  setTimeout(() => btn.classList.remove("sent", "error"), 1200);
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.ok;
}

function unitCommand(group, unit, command) {
  return postJson(`/api/installations/${activeInst}/units/${group}/${unit}/cmd`, { command });
}

// With a firmware 1.x device active the same button asks it for a STA (it has
// no units to roll-call); the reply shows in the Status tab.
document.getElementById("refreshUnitsBtn").addEventListener("click", (e) => {
  runButton(e.currentTarget, () =>
    activeLegacy !== null
      ? postJson(`/api/legacy/${encodeURIComponent(activeLegacy)}/status`)
      : postJson(`/api/installations/${activeInst}/refresh`)
  );
});

function fmt(value, decimals, unit) {
  return value == null ? "—" : `${Number(value).toFixed(decimals)}${unit}`;
}

function unitHealth(u, masterOnline) {
  if (u.online === false || (u.unit === 0 && masterOnline === false)) return { text: "desconectada", cls: "bad" };
  if (u.unit > 0 && u.synced === 0) return { text: "sin sincronizar", cls: "warn" };
  return { text: "en línea", cls: "ok" };
}

function renderLegacyUnit(view) {
  const t = targets.find((x) => x.target === activeTarget);
  const section = el("section", "unit-group");
  const header = el("div", "unit-group-header");
  header.appendChild(el("h2", "", t?.label || activeLegacy));
  header.appendChild(el("span", "unit-badge dim", "firmware 1.x"));
  section.appendChild(header);
  section.appendChild(el("p", "upcoming-empty",
    "Equipo con firmware anterior: no reporta unidades ni órdenes numeradas. " +
    "\"Solicitar estado\" le pide un STA; la respuesta aparece en la pestaña Status."));
  view.appendChild(section);
}

function renderUnits() {
  const view = document.getElementById("unitsView");
  view.innerHTML = "";
  document.getElementById("refreshUnitsBtn").textContent =
    activeLegacy !== null ? "Solicitar estado" : "Actualizar unidades";
  if (activeLegacy !== null) {
    renderLegacyUnit(view);
    return;
  }
  const snap = unitsByInst[activeInst];
  if (!snap) return;

  const latest = snap.latest_v;
  const allUnits = snap.groups.flatMap((g) => g.units);

  // Every unit must hold the same frames, otherwise FRM5 shows different
  // images: flag any unit whose frames CRC differs from the most common one.
  const crcCounts = {};
  for (const u of allUnits) {
    const crc = u.frames?.crc;
    if (crc) crcCounts[crc] = (crcCounts[crc] || 0) + 1;
  }
  const crcs = Object.keys(crcCounts).sort((a, b) => crcCounts[b] - crcCounts[a]);
  const mainCrc = crcs[0];

  const summary = el("div", "units-summary");
  summary.appendChild(el("span", "", latest > 0 ? `Última orden: v${latest}` : "Todavía no se envió ninguna orden"));
  if (crcs.length > 1) summary.appendChild(el("span", "units-alert", "Las unidades no tienen las mismas escenas grabadas"));
  view.appendChild(summary);

  for (const g of snap.groups) {
    const section = el("section", "unit-group");
    const header = el("div", "unit-group-header");
    header.appendChild(el("h2", "", `Grupo ${g.group}`));
    const masterState = g.online === true ? ["maestro conectado", "ok"]
      : g.online === false ? ["maestro desconectado", "bad"] : ["maestro sin datos", "dim"];
    header.appendChild(el("span", `unit-badge ${masterState[1]}`, masterState[0]));
    if (g.hello?.fw) header.appendChild(el("span", "unit-meta", `fw ${g.hello.fw}`));
    section.appendChild(header);

    if (g.units.length === 0) {
      section.appendChild(el("p", "upcoming-empty", "Sin reportes todavía."));
      view.appendChild(section);
      continue;
    }

    const table = el("table", "units-table");
    const head = el("tr");
    for (const h of ["Unidad", "Estado", "Orden", "Señal", "Temp.", "Error", ""]) head.appendChild(el("th", "", h));
    table.appendChild(el("thead")).appendChild(head);
    const body = el("tbody");

    for (const u of g.units) {
      const row = el("tr", u.online === false ? "offline" : "");
      row.appendChild(el("td", "unit-name", u.unit === 0 ? "U0 · maestro" : `U${u.unit}`));

      const health = unitHealth(u, g.online);
      row.appendChild(el("td", `unit-${health.cls}`, health.text));

      if (u.v == null) {
        row.appendChild(el("td", "", "—"));
      } else {
        const upToDate = u.v >= latest;
        row.appendChild(el("td", upToDate ? "unit-ok" : "unit-warn", `v${u.v} · ${upToDate ? "al día" : "atrasada"}`));
      }

      if (u.unit === 0 || u.rssi_from_master == null) {
        row.appendChild(el("td", "", "—"));
      } else {
        const weak = u.rssi_from_master < WEAK_SIGNAL_DBM || (u.rssi_at_master ?? 0) < WEAK_SIGNAL_DBM;
        const snr = u.snr_from_master == null ? "" : ` · SNR ${u.snr_from_master}`;
        row.appendChild(el("td", weak ? "unit-warn" : "", `${u.rssi_from_master} dBm${snr}`));
      }

      // Only masters have an AHT10; slaves report aht_temp_c as 0.0, so they
      // show their own temp_c.
      row.appendChild(el("td", "", fmt(u.unit === 0 ? u.aht_temp_c ?? u.temp_c : u.temp_c, 1, "°C")));

      const errors = [];
      if (u.last_error) errors.push(u.last_error);
      if (u.frames?.crc && crcs.length > 1 && u.frames.crc !== mainCrc) errors.push("escenas distintas");
      row.appendChild(el("td", errors.length ? "unit-error" : "", errors.join(" · ") || "—"));

      const actionCell = el("td");
      const staBtn = el("button", "unit-action", "STA");
      staBtn.type = "button";
      staBtn.addEventListener("click", () => runButton(staBtn, () => unitCommand(g.group, u.unit, "STA")));
      actionCell.appendChild(staBtn);
      row.appendChild(actionCell);

      body.appendChild(row);
    }
    table.appendChild(body);
    section.appendChild(table);
    view.appendChild(section);
  }
}

// ---------- boot ----------
loadInstallations();
loadProfile();
connectLogSocket();
loadSchedules();
setInterval(loadSchedules, 15000);
