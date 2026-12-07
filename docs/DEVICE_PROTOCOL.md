# Device protocol and command profile

This targets a specific device firmware: 3-letter command codes + an
optional value, no separators (`FRM5`, `BRI70`, `PPCFF0000`), sent
**UPPERCASE EXACTLY** over MQTT -- the device rejects anything else.
[`app/mqtt_client.py`](../app/mqtt_client.py) `build_payload()` is the single place that builds and
force-uppercases the final string, so nothing upstream of it (the UI, the
scheduler) needs to worry about casing.

Everything in [`profiles/device_commands.json`](../profiles/device_commands.json) becomes a button in the UI
automatically -- no frontend code changes needed to add or adjust a command:

```json
{ "id": "BRI", "label": "Brightness", "value_type": "slider", "min": 0, "max": 100, "default": 70, "unit": "%" }
```

Supported `value_type`s: `slider`, `number`, `hex_color` (color picker,
`#` stripped automatically), `toggle` (renders 0/1), and `none` (no input --
`INV`, `AUT`). Only display commands belong in the profile: they're sent as
numbered orders to a whole installation (firmware 2.0, see [`CONTEXT.md`](CONTEXT.md)).
Unit maintenance (`STA`, `ROL`) lives in the Unidades tab. A `fixed_value` field skips the input
entirely and always sends that exact value; pair it with `"confirm": true` +
`"confirm_text"` to force a confirmation dialog before sending.

**Known gaps worth closing once you have more info from the client:**
- `FRM`'s `min`/`max` in the profile is a placeholder (`min: 1`, no `max`)
  -- update it once you know how many frames are loaded on the device.
- `BLK`/`ROT` have no upper bound in the profile since the guide doesn't
  specify one; the device will reject out-of-range values regardless, so
  this is just about UI friendliness, not correctness.

**Things this app deliberately does NOT do**, per the guide:
- **SMS backup channel.** The device also accepts commands via SMS as a
  no-internet fallback, and sends status notifications to two authorized
  phone numbers. That's independent of this app and not wired in here --
  worth asking the client whether they want SMS visibility in the UI too
  (e.g. showing the same notifications this app can't see).
- **`NET`.** Turning a master's data connection off and on is an admin
  command, not an operator one, so this app doesn't offer it at all (the API
  rejects it too). `NET1` only works via SMS anyway, since a master is
  offline from MQTT's perspective once `NET0` is sent.
- **Public broker, no auth.** `broker.hivemq.com` has no username/password,
  so anyone who knows the topic name can publish to it -- the device's own
  input validation is the real safety net, not the broker. Worth knowing if
  the client ever asks "who else can control this."
- **Client ID collision.** Masters use the MQTT client ID
  `columna-<inst>-<group>-<unit>` -- this app's config uses a different one
  (`lora-smart-led-strips-app`) on purpose. Don't change it to match the
  device's, or one of the two will get disconnected by the broker.

The full MQTT contract (topics, orders, JSON status, numbering rules) is
defined by the firmware: see [`docs/MQTT_GUIDE.md`](https://github.com/carlassaraf/lora_smart_led_strips/blob/main/docs/MQTT_GUIDE.md) in the LoRa Smart
LED Strips repository.

