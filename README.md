# FocusPulse — Contactless Autonomic Coherence & Adaptive Breathing Companion

**FocusPulse** is an accessibility-first developer wellbeing & ergonomic pacing tool powered by **Presage SmartSpectra Node SDK (`@smartspectra/node-sdk`)**. It tracks contactless pulse rate, breathing rate, and HRV (`RMSSD`, `SDNN`, `Baevsky Stress Index`) locally on your workstation, computes an **Autonomic Coherence & Fatigue Index**, and drives an **Adaptive Guided-Breathing Pacer** plus ergonomic micro-break cues.

> **Live Static Preview (Non-SDK Simulation Mode):** <https://alexgootvn4-0605.github.io/focuspulse-smartspectra/>
> Live Presage SmartSpectra camera/frame-bridge streaming requires running the local Node.js server with your `SMARTSPECTRA_API_KEY`.

---

## Features

- **Native `@smartspectra/node-sdk` Integration (`useCamera()` & `useCustomInput()`):**
  - **Native Camera Mode (`useCamera()`):** Uses `CameraSelection.default` (or camera ID) directly from Node.js via `koffi` FFI bindings.
  - **Browser Frame Bridge (`useCustomInput()` + `sendFrame()`):** Captures `getUserMedia` RGBA frames in the browser UI and forwards validated buffers with strictly monotonic microsecond timestamps to `POST /api/frames`.
  - **Honest Diagnostics:** When `SMARTSPECTRA_API_KEY` is not set, FocusPulse exposes clear runtime diagnostics (`apiKeyConfigured: false`, SDK version, platform architecture, discovered cameras) and **never fabricates live SDK telemetry**.
- **Explicit Opt-In Consent Gate:** Blocks camera and frame-bridge activation until the user explicitly reviews and confirms local processing consent.
- **Live Vitals Gauges & Rolling Timeline Chart:** Displays Pulse (`bpm`), Breathing Rate (`br/min`), HRV (`RMSSD` ms & Baevsky Stress), confidence/stability status, SDK `validationStatus` hints (`kNoFaceFound`, `kTooDark`, `kOk`), and a rolling HTML5 Canvas chart.
- **Adaptive Guided-Breathing Pacer:** Dynamically adapts inhale/hold/exhale cadence (`downregulate`, `resonance`, or `steady`) based on live breathing rate and HRV strain thresholds, with keyboard shortcuts (`Space` to toggle pacer, `P` to purge) and optional gentle audio cues.
- **Ergonomic Micro-Break Trigger & Local JSON Export:** Prompts 90–120s eye/posture resets on sustained strain or 45-minute desk intervals, with local JSON summary export and one-click session purge.

---

## Quickstart

### Prerequisites

- **Node.js `>= 20.0.0`** (verified on `macOS arm64`, Node `v22.13.0`)
- Supported SmartSpectra native runtime platform (`darwin-arm64`, `linux-x64`, `linux-arm64`, `win32-x64`)
- A Presage SmartSpectra API key from [physiology.presagetech.com](https://physiology.presagetech.com/) (required only for live SDK streaming)

### Install & Run

```bash
npm install
npm test
```

Start the local server (with live SmartSpectra SDK):

```bash
SMARTSPECTRA_API_KEY=your_presage_api_key_here npm start
```

Open `http://127.0.0.1:3456` in your browser.

If you run `npm start` without `SMARTSPECTRA_API_KEY`, the server launches in **Diagnostics Mode** and lets you explore the UI in **Preview Simulation Mode (Non-SDK)** — explicitly labeled so demo data is never confused with live Presage telemetry.

---

## Architecture

```text
docs/ (Static UI + GitHub Pages Preview)
  ├── index.html      Consent gate modal, gauges, timeline canvas, adaptive pacer
  ├── app.js          SSE client, getUserMedia frame bridge, simulation fallback
  └── analytics.js    Shared deterministic coherence, fatigue & adaptive pacer math
        ▲
        │ HTTP / SSE (localhost:3456)
        ▼
src/server.js         Static server + REST API (/api/status, /api/consent, /api/frames, /api/purge)
src/sdk-bridge.js     @smartspectra/node-sdk wrapper (useCamera, useCustomInput, decodeMetrics)
src/vitals-analytics.js  Local-only volatile SessionStore + micro-break evaluation
```

---

## Consent and Data Handling

FocusPulse is built around strict **local-first privacy** and **explicit user consent**:

1. **Explicit Opt-In Camera & Biometric Consent:**
   - No camera stream (`useCamera()` or browser `getUserMedia` frame bridge) can start until the user explicitly accepts the **Camera & Biometric Consent Gate** (`POST /api/consent` with `granted: true`).
   - Revoking consent or clicking **Purge Local Session** immediately stops any active SmartSpectra session.
2. **Local Frame Processing & Zero Cloud Video Upload:**
   - All video frames remain in local process memory on the user's workstation. FocusPulse **never uploads raw camera frames, video recordings, or measured vitals** to any third-party cloud server or external database.
3. **Storage, Retention, and One-Click Deletion:**
   - Derived metrics (`pulseBpm`, `breathingRateBpm`, `rmssdMs`, `baevskyStress`, coherence/fatigue scores) are stored strictly in a bounded, volatile in-memory ring buffer (`SessionStore`, max 360 samples) — never persisted to disk unless the user explicitly clicks **Export JSON** to download a local file.
   - Clicking **Purge Local Session** (or pressing `P`, or calling `POST /api/purge`) immediately stops the active session and clears all in-memory samples, validation logs, and accumulated summaries.
4. **Presage SmartSpectra SDK Telemetry (`enableTelemetry`):**
   - `@smartspectra/node-sdk` supports `enableTelemetry` for aggregate SDK readiness/operational diagnostics (no raw frames or measured vitals are sent by the SDK).
   - FocusPulse defaults SDK telemetry to **opt-out (`enableTelemetry: false`)** unless the user explicitly opts in via the consent modal checkbox.
   - Note: Live Presage SmartSpectra SDK sessions authenticate with Presage using `SMARTSPECTRA_API_KEY`.
5. **Non-Medical Disclaimer (Zero Medical Diagnosis Claims):**
   - FocusPulse is a **non-medical developer wellbeing, accessibility, and ergonomic pacing tool**. Pulse, breathing, HRV, and coherence estimates are intended solely for general wellness and focus hygiene and **must not be used for clinical diagnosis, medical screening, treatment, or emergency monitoring**.

---

## Testing

```bash
npm test
npm run verify:sdk
```

Test coverage (`node --test`):
- `@smartspectra/node-sdk` native `koffi` load verification on host platform + real protobuf `Metrics` encode/decode round-trip
- Consent gate enforcement (`CONSENT_REQUIRED`) and missing `SMARTSPECTRA_API_KEY` diagnostics (`API_KEY_MISSING`)
- Custom frame-bridge validation (`stride`, `pixelFormat`, buffer size, strictly monotonic `timestampUs`)
- Autonomic coherence, fatigue index, adaptive breathing pacer cadence, micro-break triggers, and HTTP `/api/purge` + `/api/session/export` integration tests
