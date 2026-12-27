# Why an Echo Dot?

An Echo Dot is the best voice hardware you can get for the money. Amazon
designed it to hear a normal voice from across a room, with music playing: an
array of far-field microphones, Amazon's own audio processing, a wake word
engine tuned on real homes, a speaker, a light ring and a finished case. Used
ones cost roughly what a bare ESP32 microphone board costs, and those boards
have one or two microphones and no case.

`echo-dot-assist` keeps Amazon's microphone processing and wake word engine
while removing Amazon's cloud. Cortecho adds your own AI agent, your own tools,
and no Home Assistant.

| | **Echo Dot 2 + Cortecho** | ESP32-S3-BOX-3 | Home Assistant Voice PE | ReSpeaker 2-Mics Pi HAT + Pi | INMP441 + ESP32 |
|---|---|---|---|---|---|
| Microphones | **7 MEMS** [1][2] | 2 digital [3] | 2 [4] | 2 [5] | 1 [6] |
| Audio front end | **Amazon's** (beamforming, echo cancellation, noise reduction) [2] | ESP-SR [3] | XMOS XU316: echo cancellation, noise removal, AGC [4] | Software on the Pi | None |
| Wake word | **Amazon's engine** [2] | ESP-SR wake word [3] | microWakeWord [4] | Software (openWakeWord, Porcupine…) | None |
| Speaker | **Built in** | Built in | Built in | No | No |
| Case | **Finished** | Finished | Finished | No | No |
| Soldering | **None** | None | None | Header/solder depends on the kit | Yes |
| Typical price | **Used, about a dev board** | $49.95 [3] | $59–69 [4] | ~$15–25 + a Pi | ~$5–10 |
| Needs Home Assistant? | **No** | No, but you provide the firmware | **Yes** | No, but you provide everything | No, but you provide everything |

Prices and specifications were checked in November 2026; they change. Sources
are at the end of this page.

## Sources

1. [Teardown of the Echo Dot 2nd gen](https://predictabledesigns.com/product-development-teardown-of-an-amazon-echo-dot/) — seven MEMS microphones.
2. [echo-dot-assist](https://github.com/Gamer92000/echo-dot-assist) — keeps Amazon's microphone processing and wake word engine.
3. [ESP32-S3-BOX-3, Adafruit](https://www.adafruit.com/product/5835) — two digital microphones, ESP-SR, speaker, $49.95.
4. [Home Assistant Voice Preview Edition](https://www.home-assistant.io/voice-pe) — dual mics, XMOS XU316 with echo cancellation/noise removal/AGC, speaker, case; $59–69 at retailers.
5. [ReSpeaker 2-Mics Pi HAT](https://wiki.seeedstudio.com/ReSpeaker_2_Mics_Pi_HAT/) — two microphones, Raspberry Pi HAT.
6. [INMP441 datasheet](https://www.invensense.com/products/digital/inmp441/) — single digital microphone.
