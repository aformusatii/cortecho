<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/logo-dark.svg">
  <img src="docs/img/logo-light.svg" alt="Cortecho" width="360">
</picture>

# A brain for your Echo Dot

**Your own AI voice assistant, on the Echo Dot you already own.**<br>
No Alexa. No Home Assistant. One container on your network.

[![CI](https://github.com/aformusatii/cortecho/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/aformusatii/cortecho/actions/workflows/ci.yml)
[![Docker image](https://github.com/aformusatii/cortecho/actions/workflows/docker-image.yml/badge.svg?branch=main)](https://github.com/aformusatii/cortecho/actions/workflows/docker-image.yml)
[![Release](https://img.shields.io/github/v/release/aformusatii/cortecho)](https://github.com/aformusatii/cortecho/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[How it works](#how-it-works) · [Features](#features) · [Quick start](#quick-start) · [FAQ](#faq) · [Documentation](#documentation)

</div>

Say the wake word, ask anything, and hear the answer in a voice you picked.
Cortecho is the brain for a rooted Echo Dot running
[echo-dot-assist](https://github.com/Gamer92000/echo-dot-assist), the project
that frees the Echo from Amazon.

> "Computer, what's on my calendar tomorrow?"
>
> "Set a timer for ten minutes for the pasta."
>
> "Turn on do not disturb in the kitchen."

**You need** an Echo Dot 2nd gen (the only model tested so far) that you root
yourself, a machine that runs Docker on the same network, and an OpenAI API key.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/diagrams/architecture-dark.svg">
  <img src="docs/img/diagrams/architecture-light.svg" alt="How Cortecho works: you ask a rooted Echo Dot a question; it streams the audio over the encrypted ESPHome API to Cortecho on your network, which listens, transcribes, thinks with your tools and MCP connectors, speaks with OpenAI or ElevenLabs, and hands the Echo a reply it plays." width="100%">
</picture>

The Echo keeps what Amazon does well (the microphones, the audio processing,
the wake word, the speaker) and loses the Amazon cloud. `hassmic`, the
echo-dot-assist program on the Echo, is an ESPHome server; Cortecho is its only
voice assistant client. The link is encrypted with the Echo's API key (Noise),
which also lets Cortecho set the Echo's clock. One Cortecho serves every Echo in
the house.

### One turn, step by step

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/diagrams/turn-sequence-dark.svg">
  <img src="docs/img/diagrams/turn-sequence-light.svg" alt="Sequence diagram of one voice turn: connect, listen until 800 ms of silence, transcribe, run the agent and an MCP tool, stream text to speech from the first sentence, the Echo downloads and plays the reply, and listens again without the wake word when the agent asks a follow-up question." width="100%">
</picture>

Cortecho ends listening itself, transcribes while you finish the sentence,
and prepares the speech from the first sentence of the answer, so the reply
starts playing while the rest of its audio is still being generated. Understanding
and Voice can each use OpenAI or ElevenLabs (mixed freely); the Thinking step
always uses OpenAI. Every message is in [How a turn works](docs/protocol.md).

## Features

| | |
|---|---|
| 🎙️ **Real conversation** | Ask, listen, and answer back. Follow-up questions need no second wake word. |
| 🗣️ **OpenAI or ElevenLabs voices** | Mix them freely for hearing and speaking, and preview any voice before you save. [Voices](docs/voices.md) |
| 🧰 **Your tools** | Home Assistant, Gmail and Google Calendar (after a one-time Google OAuth setup), or any MCP server, the common way to give an AI tools. Plus web search, scripts and HTTP calls. [Connectors](docs/connectors.md) |
| ⏲️ **Timers** | Name them, pause them, add time, ask what is left. |
| 🎛️ **Control of the Echo itself** | Wake word, volumes, equalizer, do not disturb, light ring and firmware: in the browser, and by voice for whatever you allow. |
| 🏠 **Every room** | One Cortecho serves all your Echos, each with its own prompt, voice, memory and tools. Pair the Echos once and only the nearest one answers. |
| 📞 **Drop In and announcements** | Call another Echo by name, or speak on one or all of them with one HTTP call. |
| 🔒 **Nothing goes to Amazon** | The link to the Echo is encrypted. Only the AI services you choose receive your requests. |
| 🖥️ **Set up in the browser** | Cortecho finds your Echos and secures the link. Everyday settings are all in the browser. |

![The Cortecho status page: two connected Echos, the voice providers and the latest questions with their answers](docs/screenshots/readme/status.png)

<details>
<summary><b>More screenshots</b>: voices, Echo settings, connectors, timers, phone</summary>

![The ElevenLabs voice picker, with a sample button next to each voice](docs/screenshots/readme/elevenlabs-voices.png)

![The settings of one Echo: wake word, volumes and do not disturb, each with a switch that exposes it to voice control](docs/screenshots/readme/echo-settings.png)

![The Connectors tab with Google Calendar and Home Assistant connected](docs/screenshots/readme/connectors.png)

![Two named timers running on the kitchen Echo, each with pause and cancel](docs/screenshots/readme/timers.png)

<p align="center"><img src="docs/screenshots/readme/phone.png" alt="The Cortecho status page on a phone" width="260"></p>

</details>

## Quick start

**1. Prepare the Echo.** Root it and install
[echo-dot-assist](https://github.com/Gamer92000/echo-dot-assist) in ESPHome mode.
This is the hard part, and it is done once:

- The unlock needs a PC running Linux directly (a live USB stick works, a virtual
  machine does not) and a micro-USB cable. No soldering.
- It can fail and leave the Echo unusable. Older Echo firmware is likelier to
  unlock, so keep the Echo off Wi-Fi until then.

Then check the Echo against [this list](docs/echo-setup.md#ready-for-cortecho).

**2. Start Cortecho** on a machine on the same network. Make a folder:

```bash
mkdir -p cortecho/data && cd cortecho
```

Save this in it as `docker-compose.yml`:

```yaml
services:
  app:
    image: ghcr.io/aformusatii/cortecho:latest
    ports:
      - "3000:3000"
    volumes:
      - ./data:/app/data
    env_file:
      - path: ./cortecho.env
        required: false
    restart: unless-stopped
    stop_grace_period: 15s
```

Then start it:

```bash
docker compose up -d
```

**3. Open `http://<this-computer>:3000`** and follow **Setup**. Enter your OpenAI
key; Cortecho finds the Echo, secures the link and plays a sound on it. Say the
wake word and ask "What time is it?".

Settings and paired Echos are kept in `./data`, which UID 1000 must be able to
write. For version pinning, upgrades and backups see
[deployment](docs/deployment.md). To run from source, or to try it
[without an Echo](docs/development.md#by-hand-without-an-echo), see
[development](docs/development.md).

> [!WARNING]
> The web UI has no login. Keep it on a trusted network, or put a reverse proxy
> with authentication in front.

## FAQ

**Why an Echo Dot?** It has seven far-field microphones, Amazon's own echo
cancellation and wake word engine, a speaker and a finished case. A used one
costs about as much as a bare microphone board. [See it compared](docs/why-echo-dot.md) with the
ESP32-S3-BOX-3, Home Assistant Voice PE and others.

**Which Echo models work?** The Echo Dot 2nd gen (`RS03QR`) is the only one
tested. Other models that echo-dot-assist supports will probably work; please
report yours with the
[device report](https://github.com/aformusatii/cortecho/issues/new?template=device-report.yml).

**Do I need Home Assistant?** No, but you can connect it to control your home by
voice.

**Can it play music?** You cannot ask for a song or a radio station yet.

**Does it work without the cloud?** Not out of the box: thinking uses OpenAI, and
speech uses OpenAI or ElevenLabs. `OPENAI_BASE_URL` can point at a compatible
local server ([configuration](docs/configuration.md#1-environment-only)), but a
tested local recipe is still on the roadmap.

**What does it cost to run?** Cortecho is free, with no subscription. You pay
OpenAI, and ElevenLabs if you use it, for each request; the price depends on the
models you pick.

**How fast is it?** About 2.7 seconds on average from the end of your question to
the first word, [measured](docs/performance.md) with a simulated Echo and the
real OpenAI API.

**Can I change the wake word?** Yes: pick any wake word installed on the Echo from
its page in Cortecho. [More about wake words](docs/echo-setup.md#wake-word).

**Can I go back to Alexa?** Yes: undo the echo-dot-assist installation and
register the device with Amazon again.

## Documentation

| Set up | Use | Build |
|---|---|---|
| [Echo setup](docs/echo-setup.md) | [Voices](docs/voices.md) | [How a turn works](docs/protocol.md) |
| [Deployment](docs/deployment.md) | [Connectors (MCP)](docs/connectors.md) | [Development](docs/development.md) |
| [Configuration](docs/configuration.md) | [HTTP API](docs/http-api.md) | [Add your own tool](docs/development.md#adding-a-tool) |
| [Set up with a coding agent](docs/setup-with-an-agent.md) | [Troubleshooting](docs/troubleshooting.md) | [Speed](docs/performance.md) |

**On the roadmap:** speech-to-speech conversations, a tested fully local recipe,
more example tools, and more tested Echo models.

## Contributing and license

Contributions are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md). Report
security problems as described in [SECURITY.md](SECURITY.md). Changes are in the
[changelog](CHANGELOG.md). Licensed under [MIT](LICENSE).

The Echo firmware and the root procedure are
[echo-dot-assist](https://github.com/Gamer92000/echo-dot-assist) by its
contributors. Cortecho is not affiliated with Amazon. Amazon, Echo and Alexa are
trademarks of Amazon.com, Inc.
