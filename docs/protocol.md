# How a turn works

Cortecho speaks the ESPHome native API, because that is what `hassmic` (from
[echo-dot-assist](https://github.com/Gamer92000/echo-dot-assist)) exposes on the
Echo. The Echo is the server; Cortecho is its voice assistant client. The
implementation follows hassmic's `proto_esphome.c` and Home Assistant's
ESPHome assist satellite.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="img/diagrams/turn-sequence-dark.svg">
  <img src="img/diagrams/turn-sequence-light.svg" alt="Sequence diagram of one voice turn between you, the Echo Dot, Cortecho, the OpenAI API and tools." width="100%">
</picture>

## The exchange

| # | Direction | Message | Notes |
|---|---|---|---|
| 0 | app → Echo | Noise handshake (NNpsk0, the API key), `HelloRequest`, `ConnectRequest`, `DeviceInfoRequest`, `SubscribeVoiceAssistantRequest{subscribe, API_AUDIO}` | After every (re)connect. hassmic logs `voice assistant: subscribed` |
| 0a | app → Echo | `ListEntitiesRequest` | After the voice-assistant subscription, every connect. Read only |
| 0b | Echo → app | `ListEntities*Response` × n, `ListEntitiesDoneResponse` | Binary sensor, sensor, text sensor, switch, number, select, button, light, media player, update, event, services. Unknown types are ignored at debug |
| 0c | app → Echo | `SubscribeStatesRequest` | Only after `ListEntitiesDoneResponse`; every later state change arrives unsolicited |
| 0d | app → Echo | `VoiceAssistantConfigurationRequest` → `VoiceAssistantConfigurationResponse` | Every connect: available wake words, active ids, max active |
| – | app → Echo | `PingRequest` every 10 s | Nothing from the Echo for 25 s → reconnect (1 s doubling to 30 s) |
| – | Echo → app | `GetTimeRequest` | After our first ping once hassmic has started, then every 6 h. We answer `GetTimeResponse{epoch, POSIX TZ rule}`. **Only over the keyed link** does hassmic set its clock and zone from it |
| 1 | Echo → app | `VoiceAssistantRequest{start, wake_word_phrase}` | Wake word, action button, or a follow-up |
| 2 | app → Echo | `VoiceAssistantResponse{port:0}`, `RUN_START`, `STT_START` | Ring → listening |
| 3 | Echo → app | `VoiceAssistantAudio` × n | 16 kHz s16le mono, 4 KiB pieces, gain-controlled by hassmic. It streams until we end listening (or sends `end=true` itself when its experimental `end_of_request` setting is on; off by default) |
| 4 | app | VAD | Our VAD does what Home Assistant's does: speech then 800 ms of silence ends the request; no speech for 8 s, or 15 s in total, too. The noise floor adapts, also to room noise that hassmic's gain lifted above -50 dBFS |
| 4b | app → Echo | `STT_VAD_END` | Mic off, ring → thinking |
| 5 | app → Echo | `STT_END{text}`, `INTENT_START` | After transcription, which already started 300 ms into the closing pause (see [performance](performance.md)). Nothing usable → `ERROR{code:"stt-no-text-recognized"}` + `RUN_END`: quiet end |
| 6 | app | agent, then TTS | Responses API with tools, streamed; TTS starts on the first sentence while the agent writes the rest. The whole answer and the first audio are awaited |
| 7 | app → Echo | `INTENT_END{continue_conversation}`, `TTS_START{text}`, `TTS_END{url}`, `RUN_END` | `url` = the **Reply address** (`network.replyBaseUrl`, Settings → Network) + `/api/reply-audio/<random id>.wav` |
| 8 | Echo → app | `GET <url>` | A WAV (24 kHz) that streams while speech is still generated |
| 9 | Echo → app | `VoiceAssistantAnnounceFinished` | hassmic plays replies like announcements: playback is over, the turn ends |
| 10 | Echo → app | `VoiceAssistantRequest{start}` again | Only after `continue_conversation=1`: the wake sound plays, then it listens without the wake word |

## Echo entities and settings (R1)

hassmic lists the Echo's own entities on every connect. Cortecho keeps the
list and its latest states in memory per Echo (never in SQLite) and exposes
them read-only at `/api/devices/:id/entities`. `ListEntities*Response` carries
`object_id`, key, name, icon, entity category (none/config/diagnostic), device
class, and the type-specific metadata (unit and min/max/step for numbers,
options for selects, effects/colour modes for the light, event types, service
arguments). State messages use the standard ESPHome layouts; `missing_state`
becomes `null`.

The `sendspin_pairing_token` text sensor is a secret: the list carries
`secret: true` with `state: null`, and only an explicit
`GET /api/devices/:id/entities/:key/secret` returns its value (never cached,
never logged).

The Echo is still the only writer of its own state. A person's action (the
Echo page or the HTTP API) sends one command; nothing is written on connect,
startup or by a migration.

## Changing the Echo's settings (R3-R6)

The Echo page writes the entities it lists. One route,
`POST /api/devices/:id/entities/:key/command`, carries a discriminated body
whose `type` must match the live entity. The app validates against what the
Echo reported (number min/max/step, select options, light effects/colour modes)
before sending.

- `SwitchCommandRequest` for switches.
- `NumberCommandRequest` and `SelectCommandRequest` for their controls.
- `LightCommandRequest` for the ring: on/off, brightness, RGB colour and
  `color_mode = 35` (RGB). hassmic applies only the fields that are present;
  brightness and colour also send `state: true` so the ring comes on.
- `MediaPlayerCommandRequest` for volume, stop and a URL with the
  `announcement` flag (speech rather than music). Mute/unmute writes the Echo's
  `mute` switch when it is listed, as Home Assistant does: hassmic's own media
  command ignores mute and unmute, so the switch is the only path that works.
  The media command is used only by a build that lists no mute switch.
- `ButtonCommandRequest` for `identify`, `stop_ringing` and `end_drop_in`.
  `restart` and `factory_reset` use the same message behind a confirmation
  dialog. After a factory reset Cortecho clears its stored key and reconnects
  plaintext: the Echo is in the same "needs adoption / Secure now" state as a
  new unkeyed device. Cortecho never sends anything that clears the Echo's key.
- `UpdateCommandRequest` for firmware: `check` in one click, `install` only
  after a confirmation dialog. hassmic accepts an install only over the keyed
  (Noise) link, so the button is disabled on plaintext. Progress is the
  Echo's `progress` percentage. There is no auto-update.

A stateful write returns only after the Echo sends a state update matching the
request (switch/number/select/light/media volume/mute/stop), within a few
seconds; a timeout is `ECHO_UNCONFIRMED`. Commands with no state to report
(buttons, a media URL, update check/install) are reported as sent. A target
that already equals the reported value is an idempotent success.

## Wake word (R2)

`SubscribeVoiceAssistantRequest` is followed by
`VoiceAssistantConfigurationRequest` (121). The response (122) has the
available wake words (`id`, `wake_word`, `trained_languages`), the active ids
in listening order, and `max_active_wake_words` (hassmic caps it at 2). The
Echo page shows "Wake word" and, when the max is above 1, "Wake word 2" with
"No wake word" first.

A choice sends `VoiceAssistantSetConfiguration` (123) with the active ids,
first first, then requests 121 again and shows what the Echo reports. The
list is never empty: hassmic ignores an empty one. "No wake word" in the
second select sends only the first id. hassmic saves the choice itself and
switches without a restart. An empty available list (engine set to Home
Assistant, or no models) disables the controls and links to the Echo's
`web_ui_address`.

## Voice control (R7)

The voice agent gets one tool, `echo_control`, built per turn from the Echoes'
live entity lists and the owner's Expose list. It sends the same command
messages as the Echo page (`SwitchCommandRequest`, `NumberCommandRequest`,
`SelectCommandRequest`, `LightCommandRequest`, `MediaPlayerCommandRequest`,
`ButtonCommandRequest`, `UpdateCommandRequest`) over the same one link, through
the same `DeviceManager.commandEntity` validation and confirmation path. It is
not destructive: the per-entity "Expose to voice" switch is the gate, as Home
Assistant's Assist Expose list is.

Pressing `restart` or `factory_reset` and installing firmware
(`install_update`) additionally use the registry's confirm-by-voice barrier
(`mcp/confirmations.ts`): the first call only stores a pending action on the
speaker's session and returns `pending`, the model says exactly what will
happen ("This restarts the kitchen Echo. Should I?"), the microphone stays open
as for any pending action, and only a later turn with the same arguments runs
it. Every other action runs immediately.

An entity that is not exposed is absent from the tool description entirely.
The defaults follow D3: the light, switches and the media player are exposed,
except entities the Echo marks config or diagnostic (Home Assistant's Expose
list skips those, e.g. `wake_sound` and `adaptive_brightness`); numbers,
selects, buttons and the firmware update are not. Sensors, binary sensors and
text sensors can be exposed for read-only questions and start off; services and
events wait for M7. Secrets are never exposable. The list is one SQLite row per
device + `object_id` (synthetic wake-word ids included), and never touches the
Echo.

A request without an Echo name targets the Echo that heard it; a name targets
that Echo, and several matches make the tool ask which one. A web `/api/ask`
turn has no speaking Echo and must name one. The tool returns the state the
Echo confirmed, so the spoken answer matches the report.

Media mute/unmute always writes the Echo's own `mute` switch when it is listed
(hassmic acts on the switch; its media command ignores mute and unmute), even
if the switch itself is not exposed: muting is part of the exposed media
player. The media player's mute command is only the fallback for a build that
lists no mute switch.

## Assist timers (R8)

hassmic advertises `TIMERS` (bit 8) in `DeviceInfoResponse.voice_assistant_feature_flags`.
Cortecho runs the timers itself, as Home Assistant's intent timers do, and
events go to the Echo that started them over that Echo's one link:

`VoiceAssistantTimerEventResponse` (115), client → device:

| field | name | |
|---|---|---|
| 1 | `event_type` | 0 started, 1 updated, 2 cancelled, 3 finished (the enum is 0-based, as hassmic's `on_timer` reads it) |
| 2 | `timer_id` | string |
| 3 | `name` | string, `""` for "a timer for 5 minutes" |
| 4 | `total_seconds` | the longest the timer ever had left; only grows with added time |
| 5 | `seconds_left` | `ceil(remaining)`; 0 on cancel/finish |
| 6 | `is_active` | false while paused, and on cancel/finish |

Timers live **in memory in Cortecho**, per Echo: a process restart loses them,
and there is no timer write on connect. Up to 8 timers per Echo (hassmic's
running table), 24 h maximum, 60-character names. The service supports start,
cancel, cancel all, pause, resume, add/remove time and status; `created`
lengths never change, so "the 5 minute timer" keeps its name after time is
added.

hassmic keeps its own running table by id and republishes the timer entities:
`next_timer` (ISO 8601 end of the running timer that ends first, paused ones
left out), `next_timer_name`, `next_timer_length`, `timer_ringing` and
`ringing_timers` (names, or the length of an unnamed timer). `ringing_timers`
is one string joined with `", "` (`core_timers_ringing`), so the API splits it
on that separator to list the names; a timer name that itself contains `", "`
is inherently ambiguous there and shows as two, which is why `timer_ringing`
stays the authoritative ringing state. On `finished` it
rings (up to 4 timers, for `timer_ring` seconds, default 60). A ring ends on
the `stop_ringing` button, the media player's stop, a stop word ("stop",
"stopp", …) or the ring time; `timer_stop_any` (off by default) lets any
request stop it. A timer that is cancelled does not silence a different one
that is already ringing.

The voice tool `timer` is offered to the speaking Echo when it advertises
`TIMERS`. It starts ("set a timer for 5 minutes on the pasta"), reports status,
pauses/resumes, adds/removes time, cancels one or all, and sends `stop_ringing`
for "stop the timer". It is not destructive and needs no Expose switch. A bare
"stop" while a timer rings never reaches the model: hassmic's `core_transcript`
stops the ring and cancels that run itself, exactly as with Home Assistant.
Several timers with no name is an error the assistant turns into a question.
A timer that finishes while the Echo is disconnected is dropped (the Echo
cannot ring); the service keeps counting while only the link is down, and a
timer is re-sent only by a later event, never on connect.

## Events and sensors (R9)

hassmic's event entities (`button`, `wake_word`, `sound`, `drop_in_result`)
arrive as ordinary `EVENT` messages: field 1 the entity key, field 2 the event
type. Every message is one occurrence, even when the type repeats. Cortecho
keeps a bounded, in-memory log per Echo (50 entries, newest first) with the
time it received each one, and shows it on the Echo page. The log is never
stored in SQLite and never sent to the model; there is no rule engine on it
(decision D1).

The other read-only entities (`illuminance`, the timer sensors,
`last_heard`/`last_reply`, `last_request_whispered`, `bluetooth_speaker`,
`drop_in`/`drop_in_with`, `arbitration_peers`, `wifi_motion`) are part of the
normal entity list and state stream.

`last_request_whispered` is hassmic's whisper sensor. Its detector scores the
request as the end of speech arrives, while speech-to-text still runs, so the
state is already in the entity store when the agent is called. A whispered
request adds one developer message to the model input ("The user whispered
this request. Answer quietly, in a whisper, as they did."). It is a message,
not part of the instructions, so the cached prompt prefix stays the same.

## Echo to Home Assistant actions (R10)

Cortecho takes Home Assistant's place for the Echo's actions. On every connect
it sends `SubscribeHomeassistantServicesRequest` (34) and
`SubscribeHomeAssistantStatesRequest` (38), after the voice-assistant
subscription. Both are registrations, like `VoiceAssistantConfigurationRequest`,
not writes to the Echo. hassmic then sends `HomeassistantActionRequest` (35:
`service` field 1, `data` 2, `data_template` 3, `variables` 4, `is_event` 5).

Cortecho handles:

- `assist_satellite.announce` with `message` (Bluetooth messages): speaks the
  message on the Echo that sent it, as an announcement through the normal TTS
  and reply-audio path, with no chime (`preannounce` stays empty). A busy Echo
  gets a few seconds to finish, then the announcement is dropped.
- `esphome.<node>_arbitration_key` with `network` and `key`: runs the target
  Echo's `arbitration_key` service with `ExecuteServiceRequest`, in order. The
  target is looked up by the ESPHome node name (`-` becomes `_`, as Home
  Assistant names it) among the Echos Cortecho manages; it must be connected
  and its link keyed. The key is never logged.
- `esphome.tag_scanned` with `tag_id`: records the tag's scan time. This is an
  event and needs no permission, so it is recorded even when the owner has the
  Echo's actions switched off. A later state request
  (`SubscribeHomeAssistantStateResponse`, 39, `entity_id` 1, `once` 3) for
  `tag.<tag_id>` is answered with `HomeAssistantStateResponse` (40,
  `entity_id` 1, `state` 2); unknown tags get no answer, as Home Assistant
  sends nothing for a missing entity. The time is strictly increasing, because
  the other Echo's `arb.c` only attests when the state changes.

The per-Echo **Home Assistant actions** switch is off by default. Events are
always recorded; the switch gates only the actions Cortecho performs for that
Echo (announce and arbitration key). It is a device property in SQLite, not a
behaviour setting, and the link reads it live.

## Drop In and the light ring (R11)

- `drop_in` (`ExecuteServiceRequest`, one string arg `target`): calls another
  Echo of the arbitration network. Cortecho resolves the named managed Echo
  and sends its learned ESPHome node name, which is what hassmic matches. The
  calling Echo's link must be keyed (hassmic refuses it otherwise). The target
  Echo reports the call through `drop_in`/`drop_in_with` and the
  `drop_in_result` event; `end_drop_in` is the normal button.
- `light_ring_leds` (`ExecuteServiceRequest`, one string-array arg `colors`,
  field 9): one `#rrggbb` (or `''` for dark) per LED from the fill's start,
  up to hassmic's 24. The service exists only while the per-LED feature is on;
  the page derives the LED count from `light_ring_rotation` (max + 1). The
  message is far below the 8 KiB encrypted-message limit.

Both are also part of the owner's Expose list: `drop_in` can be exposed to the
voice tool (default off) and `end_drop_in` is an ordinary button. The internal
`arbitration_key` service and the per-LED service stay out of voice control.

## Rules that keep the Echo from hanging

The Echo gives up on its own after more than **30 s in one state**
(listening or thinking; hassmic's `PIPELINE_TIMEOUT`), so the app must finish
each state well inside that, and it must always end the turn itself:

- every turn ends with `RUN_END` (after the reply) or `ERROR` + `RUN_END`;
- any failure before the reply is handed over → a short **spoken apology**;
  if even that fails → `ERROR{code:"pipeline-error"}` (the Echo plays its
  error sound);
- `VoiceAssistantRequest{start:false}` (action button, "Computer, stop") is an
  abort: the turn is dropped and nothing more is sent for it;
- no reply handed over within the turn deadline (24 s) after the end of speech
  → abort + apology (listening itself is bounded by the VAD's 15 s);
- the link drops mid-turn → the turn is aborted and recorded.

## Several Echos

Each Echo is its own ESPHome server, and hassmic gives the voice assistant to
its **first** subscriber only. Cortecho therefore opens **exactly one link per
Echo**, subscribes after every connect, and never opens the same `host:port`
twice. Never run a second client (a dev server, Home Assistant) next to the
deployed instance while a device is enabled.

The Echoes also need to be paired with each other, or every Echo that hears
the wake word answers. Pairing is done on the devices, not in Cortecho. The
device's own status page (`http://<echo-ip>:28931`) must show it as a member of
the network.

## Follow-up questions

`followUp.mode` (default `tool`): the model decides. It is offered a built-in
tool, `listen_for_reply({wait_seconds, question?})`, and the instructions
explain the Echo's interaction model (the ring goes off after a reply unless
it calls the tool). When it calls it, `INTENT_END` carries
`continue_conversation=1`. After playing the answer the Echo plays its wake
sound and starts a new run without the wake word, and the VAD waits
`wait_seconds` (clamped to the configured shortest/longest wait) for the answer
to start. If nobody answers, the run ends quietly.

The tool costs no extra model round trip. A response with the reply text and
the call together is the final answer; if the model calls it without writing
text, its `question` argument is spoken instead. Modes: `tool`; `question`
(the old heuristic: listen when the answer ends with "?"); `always`; and
`never`.

## Storage

Each turn is stored in SQLite (newest 1000) with transcript, reply, tool calls,
Echo and timings: speech end → transcript → reply → audio ready → played, in ms
from the Echo's request. Audio is never stored unless `DEBUG_AUDIO_DIR` is set.
