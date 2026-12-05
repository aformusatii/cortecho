# Home Assistant parity: Echo settings, wake word and voice control

**Status:** R1-R11 implemented on `feat/home-assistant-parity` (M1-M7);
R12 (Bluetooth proxy) is out of scope (decision D2). **Rule:** [AGENTS.md, Home
Assistant parity](../AGENTS.md#home-assistant-parity-the-goal-and-the-boundary).
**Reference:** hassmic `src/hassmic/proto_esphome.c` at echo-dot-assist
`2eebb42`. The code wins over this page; check it again before each milestone.

## 1. Goal

Cortecho takes Home Assistant's place for the Echo. Everything Home
Assistant's ESPHome integration offers for an Echo running hassmic, Cortecho
must offer as well: the same settings, the same actions, voice control as
with Assist, and nothing beyond what Home Assistant can send.

Cortecho speaks the ESPHome native API as Home Assistant's client: hello and
ping, device info, time, the voice assistant and announcements, `SetKey`
adoption, the Echo's entities and live states, its settings, buttons, media
player and firmware, wake words, Assist timers, events and sensors, the
Echo-to-Home-Assistant actions, and the Drop In and light-ring services. This
page specifies each requirement and what was delivered.

## 2. What Home Assistant gets from hassmic

hassmic lists these entities to every API client (`send_setting_entities`,
`send_light_entities`, the media player). An entry marked *feature* appears
only while that feature is switched on in the Echo's settings page (`listed()`).
When the list changes, hassmic closes its links and the client lists the
entities again on reconnect.

| Area | Entities (object id, type) |
|---|---|
| Sound | `mute` switch, `do_not_disturb` switch, `wake_sound` switch (config), `equalizer_bass` / `_mid` / `_treble` numbers (-6…6 dB), `assistant_volume` / `sounds_volume` / `timer_volume` / `call_volume` numbers (*feature*: separate volumes; call volume needs Drop In) |
| Media | `media_player` (play URL, volume, mute/unmute, stop; `announcement` flag) |
| Wake word | the voice assistant configuration (§4.2), `wake_word` event (*feature*: wake events) |
| Lights | `light_ring` light (on/off, brightness, RGB; *feature*: custom ring), `light_ring_fill` / `light_ring_rotation` numbers and `light_ring_leds` service (*feature*: per-LED), `led_auto_brightness` switch, `led_brightness` number, `adaptive_brightness` switch / `screen_brightness` / `adaptive_brightness_adjustment` numbers (models with a screen), `illuminance` sensor (*feature*: light sensor) |
| Timers | `timer_ringing` binary sensor, `ringing_timers` / `next_timer_name` / `next_timer` text sensors, `next_timer_length` sensor, `stop_ringing` button, plus the voice-assistant timer events (§4.6) |
| Buttons and sounds | `button` event (action button presses), `sound` event (*feature*: sound detection), `last_request_whispered` binary sensor (*feature*), `last_heard` / `last_reply` text sensors (*feature*: request text) |
| Bluetooth | `bluetooth_pairing` switch (*feature*: Bluetooth audio), `bluetooth_speaker_search` / `play_on_bluetooth_speaker` switches, `bluetooth_speaker` text sensor, `bluetooth_speaker_delay` number (*feature*: Bluetooth speaker) |
| Drop In | `drop_in` service (call another Echo), `drop_in_with` / `drop_in` text sensors, `end_drop_in` button, `drop_in_result` event (*feature*: Drop In) |
| Multi-Echo | `arbitration_key` service, `arbitration_peers` sensor (*feature*: arbitration) |
| Experimental | `wifi_motion` binary sensor, `wifi_motion_sensitivity` number (*feature*) |
| System | `firmware` update (check, install; install only over the keyed link), `identify` button, `restart` button, `factory_reset` button, `web_ui_address` text sensor, `sendspin_pairing_token` text sensor (a secret) |

hassmic also *sends* to the client: Home Assistant actions (`HomeassistantActionRequest`:
`assist_satellite.announce` for Bluetooth messages, `esphome.<node>_arbitration_key`
between Echos, the `esphome.tag_scanned` event) and one-off state requests
(`SubscribeHomeAssistantStateResponse`, for arbitration). And it runs a
Bluetooth proxy for Home Assistant's Bluetooth integrations.

**Not offered to Home Assistant, so out of scope** (`listed()` returns 0):
microphone level, denoise, Bluetooth announcements and language, the adb
Wi-Fi switch, arbitration join, the screensaver, sound-detection and Wi-Fi
motion on/off, SoC temperature, CPU usage. The same goes for the Echo's
settings page (`:28931`), wake-word model downloads, `hassmic.conf` and files
on the Echo.

## 3. Gap overview

| Home Assistant feature | Cortecho today | Requirement |
|---|---|---|
| Adopt and encrypt (SetKey) | ✅ | n/a |
| Voice assistant, follow-ups, announcements | ✅ | n/a |
| Time sync | ✅ | n/a |
| Entity list and live states | ✅ | R1 |
| Wake word and Wake word 2 selects | ✅ | **R2 (first)** |
| Switches, numbers, selects, light | ✅ | R3 |
| Media player controls | ✅ | R4 |
| Buttons (identify, stop ringing, restart, factory reset) | ✅ | R5 |
| Firmware update entity | ✅ | R6 |
| Voice control of the Echo's entities (Assist) | ✅ | R7 |
| Assist timers | ✅ | R8 |
| Events and sensors (button, sound, wake, whisper, last heard) | ✅ | R9 |
| Echo → Home Assistant actions and state requests | ✅ | R10 |
| Drop In, light ring LEDs (services) | ✅ | R11 |
| Bluetooth proxy | ❌ | R12 (out of scope) |

## 4. Requirements

### R1. Entity model (the base for everything else)

- On every connect, after the voice-assistant subscription: send
  `ListEntitiesRequest`, collect every `ListEntities*Response` until
  `ListEntitiesDoneResponse`, then `SubscribeStatesRequest`. Keep that Echo's
  entities and their latest states **in memory** in the `DeviceManager`'s
  runtime. They come from the Echo and are never stored in the database.
- Decode every entity type hassmic sends: binary sensor, sensor, text sensor,
  switch, number, select, button, light, media player, update, event,
  service. Keep `object_id`, `key`, name, icon, entity category (none/config/diagnostic),
  device class, unit, min/max/step and the options. An unknown type is logged
  once at `debug` and ignored; it is never an error.
- HTTP: `GET /api/devices/:id/entities` returns the list with states (secrets
  masked, see R3). The schemas live in `packages/shared/src/device.schema.ts`.
  The web UI receives state changes live, through the same mechanism the
  status page uses.
- `FakeEcho` lists a realistic entity set (from §2) and answers commands, so
  every requirement can be tested without the real Echo.

### R2. Wake word (first deliverable)

- On each connect, send `VoiceAssistantConfigurationRequest` (121). Keep the
  response (122): the available wake words (`id`, `wake_word`, `trained_languages`),
  the active ids, and `max_active_wake_words`.
- On the Echo page, show a **"Wake word"** select listing the available words
  by name, with the language when the same word exists in two. Show a
  **"Wake word 2"** select only when `max_active_wake_words > 1`, with "No wake
  word" as the first option, as Home Assistant does.
- When the owner picks a word, send `VoiceAssistantSetConfiguration` (123)
  with the active ids, first word first. hassmic checks the ids, saves the
  choice itself (`state/wake_word`) and switches without a restart. Afterwards,
  request the configuration again and show what the Echo actually reports.
  "No wake word" in Wake word 2 sends only the first id. An empty list is never
  sent: hassmic ignores it.
- If the list is empty (the Echo's engine is "Home Assistant", or no models are
  installed), the select is disabled and says why. It links to the Echo's
  settings page (the `web_ui_address` entity) for the engine and the models
  (download from Amazon, microWakeWord models). Cortecho doesn't do those.
- The turn history already records `wake_word_phrase`; nothing else in the
  pipeline changes.
- Voice ("change the wake word to Alexa") follows R7: the wake-word selects are
  not exposed by default.

### R3. Settings: switches, numbers, selects, light

- An **"Echo settings"** tab on the Echo page, generated from R1's list (as the
  settings forms are generated from the registry), grouped as in §2: Sound,
  Lights, Timers, Bluetooth, Drop In, System. Within a group: controls first,
  then config, then diagnostics, as Home Assistant orders entity categories.
- Controls by type: switch → toggle (`SwitchCommandRequest`); number →
  slider or field with the Echo's min/max/step/unit (`NumberCommandRequest`);
  select → dropdown (`SelectCommandRequest`); light → on/off, brightness,
  colour (`LightCommandRequest`, RGB mode).
- A control shows the state the Echo **reports**, never an optimistic value.
  A write that the Echo doesn't confirm within a few seconds shows an error.
- An entity that appears or disappears (a feature switched on the Echo's
  settings page) shows up or goes away after the reconnect. The UI never hides
  one by name.
- The `sendspin_pairing_token` is a secret: it is shown only after an explicit
  reveal, never logged, and never sent to the model.

### R4. Media player

- Volume, mute/unmute and stop from the Echo page (`MediaPlayerCommandRequest`),
  and play a URL with the `announcement` flag as Home Assistant's
  `play_media` does.
- Music playback itself (sources, queues, radio) is the music work and is not
  part of this requirement. This requirement only gives that work the media
  player commands.

### R5. Buttons

- `identify`, `stop_ringing`, `end_drop_in`: one click (`ButtonCommandRequest`).
- `restart`: a confirmation dialog that says the Echo restarts and drops its
  link for about a minute.
- `factory_reset`: a confirmation dialog that says the Echo forgets
  everything, including Wi-Fi and its key, and starts setup again. After it is
  sent, Cortecho marks the device as needing adoption, the same state as a new
  Echo with no key.

### R6. Firmware update

- Show the `firmware` update entity: installed and latest version, title,
  release summary and URL, progress while installing.
- "Check for updates" (`UpdateCommandRequest` check) in one click. "Install"
  (`UpdateCommandRequest` install) goes through a confirmation dialog that
  names both versions and says the Echo restarts. hassmic accepts an install
  only over the keyed link; on a plaintext link the button is disabled and
  says why.
- Cortecho never installs on its own: no auto-update setting. The update
  channel stays on the Echo's settings page, as with Home Assistant.

### R7. Voice control (as Home Assistant's Assist)

- A tool, `echo_control`, lets the voice agent read and change the Echos'
  **exposed** entities: turn on/off, set a number or volume, pick an option,
  press a button, set the light. It is built per turn from R1's in-memory list
  and the turn's tool snapshot, like every other tool.
- **Expose list:** per entity, the owner chooses whether the voice agent may
  control it (Home Assistant's "Expose" switch). It is stored in SQLite (one
  row per device + `object_id`; a migration that only adds). The defaults (D3)
  follow Home Assistant's: the light, switches and the media player are
  exposed, but never an entity the Echo marks **config** or **diagnostic**
  (Home Assistant's Expose list skips those); numbers, selects, buttons, the
  wake-word selects and the firmware update are not, until the owner exposes
  them. Secrets are never exposed.
- **Targeting:** a request without a named Echo means the Echo that heard it
  ("turn on do not disturb"). Naming one ("mute the kitchen Echo") targets that
  Echo by its device name. Several matches → the agent asks which one.
- The tool reports what the Echo confirmed (R3's reported state), so the
  spoken answer matches reality. Unexposed entities aren't in the tool's
  description at all.
- **A spoken yes for the irreversible actions.** Pressing `restart` or
  `factory_reset` and installing firmware (`install_update`) go through the
  same confirm-by-voice barrier as a connector tool (`mcp/confirmations.ts`,
  the registry's pending action on the speaker's session): the call in one
  turn only prepares the action and the model says exactly what will happen
  ("This restarts the kitchen Echo. Should I?"), the microphone opens as for
  any pending action, and only a later turn with the same arguments runs it.
  An exposed button is therefore not a one-utterance factory reset. Every
  other action runs at once, as before.
- The Expose list is the owner's gate, as Home Assistant's Assist is: an
  entity is controllable exactly when its "Expose to voice" switch is on.
  The tool is therefore not destructive and needs no
  `TOOLS_ALLOW_DESTRUCTIVE` entry; an environment-only switch would leave
  voice control off for everyone. There is no separate per-tool policy
  setting: the owner's choice per entity is the policy, plus the spoken yes
  the three irreversible actions always ask for.

### R8. Assist timers

- hassmic advertises `TIMERS` in `voice_assistant_feature_flags`. Home
  Assistant runs the timers itself and sends `VoiceAssistantTimerEventResponse`
  (115): started, updated, cancelled, finished, each with id, name, total and
  remaining seconds, and whether the timer is active. The Echo shows the
  timers, rings when one finishes, and updates its timer entities.
- Cortecho does the same: a timer service per device (start, cancel, pause,
  resume, add/remove time, "how much time is left", several named timers),
  voice tools for it, and the events to the Echo that started the timer. Like
  Home Assistant's, the timers live in memory. A restart loses them; say so in
  the docs.
- `stop_ringing` (R5) and the media player's stop end the ring. "Stop" by voice
  while it rings ends it as well.
- The turn deadline rules stay as they are. A timer tool call is a quick call.

### R9. Events and sensors

- Show the read-only entities on the Echo page: illuminance, timers, last
  heard / last reply, whispered, Bluetooth speaker, Drop In state, arbitration
  peers, Wi-Fi motion.
- Record events (`button`, `wake_word`, `sound`, `drop_in_result`) with their
  time in a short in-memory log per Echo, shown on the Echo page.
- `last_request_whispered`: give the turn's prompt a line when the request was
  whispered, so the model can answer quietly, as hassmic's guide suggests for
  Home Assistant's prompt template.
- Automations on events (Home Assistant's triggers) are out of scope for now
  (decision D1, §6). Events are recorded and shown, nothing reacts to them.

### R10. Echo → Home Assistant actions and state requests

- Send `SubscribeHomeassistantServicesRequest` and
  `SubscribeHomeAssistantStatesRequest` on connect, then handle what hassmic
  asks for:
  - `assist_satellite.announce` with a `message` (spoken Bluetooth messages):
    speak the message on that Echo as an announcement, without the chime.
  - `esphome.<node>_arbitration_key` (the arbitration key handed from one Echo
    to another): call the `arbitration_key` service on the Echo with that node
    name (`ExecuteServiceRequest`). Only between Echos Cortecho manages, and
    only over keyed links.
  - `esphome.tag_scanned` and the arbitration state requests: find out from
    hassmic's `arb.c` what Home Assistant answers, and answer the same way.
- Home Assistant gates this behind "Allow the device to perform Home Assistant
  actions" (off by default; events are still delivered). Cortecho gets the same
  per-device switch, also off by default, so an Echo can't make Cortecho do
  anything the owner hasn't allowed.

### R11. Services: Drop In and the light ring

- `drop_in`: on the Echo page and by voice through R7 ("drop in on the
  kitchen"), with the target Echo's name. hassmic accepts it only over the
  keyed link. `end_drop_in` (R5) ends it.
- `light_ring_leds`: the owner can set the ring LED by LED (a colour per LED)
  from the Echo page while the per-LED feature is on.

### R12. Bluetooth proxy (out of scope)

Home Assistant uses the Echo as a Bluetooth proxy for its own Bluetooth
integrations (sensors, locks). Cortecho has no Bluetooth integrations, so there
is nothing to proxy for. Out of scope (decision D2, §6). Cortecho sends no
Bluetooth proxy messages. It's listed here so the gap is known.

## 5. Constraints (from AGENTS.md, restated for this work)

- One connection per Echo: every message here goes over the device's existing
  link, owned by the `DeviceManager`. No second client, not even for a probe.
- A write is a person's action (UI, HTTP API, or voice through R7). Nothing is
  sent on connect except the reads in R1, R2 and R10. Nothing is sent by a
  migration or an import.
- Encrypted messages stay under 8 KiB. hassmic's entity list is sent as many
  small messages, so this holds; keep it in mind for `ExecuteServiceRequest`
  with long LED lists.
- After `VoiceAssistantRequest{start:false}`, the voice-run rules still apply.
  Entity commands are separate from the voice run and never block a turn.
- Tests use `FakeEcho`. Trying writes on the real Echo is the owner's call.

## 6. Owner decisions (2026-11-29)

1. **D1, automations: out of scope for now.** Home Assistant users trigger
   automations on the Echo's events (button press, sound detected, timer
   ringing too long). Cortecho records and shows the events (R9) but gets no
   rule engine and no webhooks on them.
2. **D2, Bluetooth proxy: out of scope** (R12).
3. **D3, Expose defaults: as Home Assistant does** (R7). The light, switches
   and the media player are exposed, except anything the Echo marks config or
   diagnostic (Home Assistant's Expose list skips those). Numbers (volumes,
   equalizer), selects (the wake word too), buttons and the firmware update
   are not, until the owner exposes them.

## 7. Milestones

Each milestone is one PR, testable with `FakeEcho`, with docs updated
(`docs/protocol.md`, `docs/http-api.md`, README feature list).

| M | Scope | Done when |
|---|---|---|
| M1 | R1 entity model + read-only "Echo settings" tab | ✅ The Echo's entities and states appear in the UI (FakeEcho tests; deploy still to try) |
| M2 | R2 wake word | ✅ The owner switches between "Computer" and "Alexa" from Cortecho (FakeEcho tests; deploy still to try) |
| M3 | R3 + R4 + R5 (non-destructive buttons) | ✅ Mute, DND, volumes, equalizer, light and media player work from the UI (FakeEcho tests; deploy still to try) |
| M4 | R5 restart/factory reset + R6 firmware | ✅ Confirm dialogs; install refused on plaintext links (FakeEcho tests; deploy still to try) |
| M5 | R7 voice control + Expose list | ✅ "Turn on do not disturb" works by voice on the speaking Echo (FakeEcho and Playwright tests; smoke scenario added, not run; deploy still to try) |
| M6 | R8 timers | ✅ "Set a timer for 5 minutes" rings on that Echo (FakeEcho, routes, tool and Playwright tests; smoke scenario added, not run; deploy still to try) |
| M7 | R9 + R10 + R11 | ✅ Events log, whisper hint, Bluetooth messages spoken, arbitration key handoff, Drop In by voice and from the page, ring LEDs (FakeEcho, routes, tool and Playwright tests; deploy still to try) |
