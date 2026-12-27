# Voices

Every answer passes through four stages, and you can see and change each one.
Hearing and speaking can each use **OpenAI** or **ElevenLabs**, in any
combination. Thinking runs on OpenAI.

![The voice pipeline in Settings: Listening on the device, Understanding with ElevenLabs Scribe, Thinking with OpenAI, Voice with ElevenLabs](screenshots/readme/voice-pipeline.png)

| | OpenAI | ElevenLabs |
|---|---|---|
| **Hears you with** | `gpt-transcribe` | Scribe (`scribe_v3`) |
| **Speaks with** | `gpt-realtime-2.1-mini`, 10 built-in voices | Eleven Flash v2.5 by default, with ElevenLabs' default voices or your own |
| **Shape the delivery** | Written style instructions, speed | Stability, speed |
| **What it needs** | The OpenAI key you already use for thinking | An ElevenLabs API key |

## ElevenLabs in three steps

1. Create an API key in ElevenLabs. Access to text to speech and speech to text
   is enough.
2. In Cortecho, open **Settings → Providers**, paste the key and press
   **Test key**.
3. Under **Settings → General**, set the provider for **Voice**,
   **Understanding** or both to ElevenLabs, and pick a voice.

![The ElevenLabs voice picker, with a sample button next to each voice](screenshots/readme/elevenlabs-voices.png)

Play a sample of any voice in the list, press **Listen here** to hear your own
settings in the browser, or **Play on an Echo** to hear them in the room. All of
that works before you save.

To see your own and cloned voices by name, give the key **Voices → Read**.
Without it, the list shows ElevenLabs' default voices, and you can still paste
any voice id. The kitchen can sound different from the bedroom: every Echo can
override the provider, the model and the voice.

Every voice setting, with its range and default, is in
[configuration](configuration.md#3-settings-sqlite).

## OpenAI's old speech models

They end on 2027-01-06. Cortecho 0.7 and later speaks through the Realtime API
instead, and switches installs that still use an old model by itself. Update
before that date if OpenAI is your voice.
