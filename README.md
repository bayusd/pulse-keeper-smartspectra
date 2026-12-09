# 🌊 Pulse Keeper

**Your breathing steers. Your pulse sets the storm. A blink dashes.**

Pulse Keeper is a hands-free river game powered by the [Presage SmartSpectra SDK](https://smartspectra.presagetech.com). Live human signals from your camera — **pulse rate, breathing rate + waveform, HRV, blinking, and facial expressions** — change what happens on screen in real time:

- 🫁 **Breathe in** to rise, **breathe out** to sink — the breathing waveform is your controller.
- ❤️ Your **pulse**, measured against your own resting baseline from a 20-second calibration, drives the river current: stay calm and the water stays gentle; a rising pulse brings faster water and more storm rocks.
- 🌟 **Calm breathing builds Flow** — a score multiplier that rewards slow, steady breaths.
- 👁️ **Blink** to dash through a rock.
- ♿ **Accessibility mode**: fully hands-free play (breathing + blink only, no mouse/keyboard), larger text and targets, gentler pacing. Built for people who can't use traditional controllers — and for anyone who wants a two-minute calm-down that feels like a game.

> Signals are for general wellness and play only. Pulse Keeper is **not a medical device** and makes no diagnosis, treatment, or monitoring claims. SmartSpectra metrics are not FDA-cleared.

![Pulse Keeper gameplay with live signal HUD](docs/screenshot-game.png)

![Consent screen — camera stays off until explicit consent](docs/screenshot-consent.png)

## How it works

```
Browser (your device)                          Node server
┌──────────────────────────────┐   WebSocket   ┌──────────────────────────────┐
│ Consent screen (camera OFF   │ ────────────▶ │ @smartspectra/node-sdk       │
│ until you press the button)  │  RGB frames   │ useCustomInput() + sendFrame │
│ getUserMedia → 640×480 RGB   │               │ metrics / validation events  │
│ Game canvas + live HUD       │ ◀──────────── │ decodeMetrics → JSON relay   │
└──────────────────────────────┘   vitals      └──────────────────────────────┘
```

The SmartSpectra SDK computes all metrics **on the server process, in memory**. Frames are never written to disk. The SDK contacts Presage only to authenticate the developer API key — no frames or measured values are sent for computation. SDK telemetry is explicitly disabled (`enableTelemetry: false`).

## Setup

Requirements: Node.js ≥ 20. A free SmartSpectra API key from the [Presage Developer Portal](https://physiology.presagetech.com).

```bash
git clone https://github.com/bayusd/pulse-keeper-smartspectra
cd pulse-keeper-smartspectra
npm install
export SMARTSPECTRA_API_KEY=your_key_here   # or copy .env.example to .env
npm start
```

Open http://localhost:8787, read the consent screen, and press **“I consent — turn on my camera.”** Sit still with your face and upper chest in frame, in good light. Pulse appears after ~12 s; breathing rate needs a 30 s window; HRV needs 60 s — the HUD shows confidence bars while signals warm up.

No API key or no camera? Press **“No camera — try the Simulator”** — a clearly-labelled synthetic signal mode so anyone can try the game. The real experience uses live Presage signals.

Run the smoke test with `npm test`.

## Consent & data handling

- The camera starts **only** after an explicit consent click. A Stop button releases it immediately.
- Frames are processed in memory by the SDK and discarded. **No video is recorded, stored, shared, or retained.** The only data kept by the game is your score in the current page session.
- SDK telemetry is disabled in code (`enableTelemetry: false`), so no session summaries or device-readiness reports are transmitted.
- No accounts, no cookies, no analytics, no third-party AI services.

## Tech

- `@smartspectra/node-sdk` (custom-input frame path), `ws` for the frame/metrics relay, vanilla JS + Canvas for the game. No build step.

## License

MIT
