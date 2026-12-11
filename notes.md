# Scorpion Codebase Architecture & Module Notes

This document summarizes the active structure, responsibilities, and module boundaries of **Scorpion** (AI Technical Interview Prep & Meeting Co-Pilot).

---

## 1. Entrypoints, Configuration & Scripts

### `package.json`

- Product metadata: `name: "scorpion"`, `productName: "Scorpion"`, `appId: "com.microsoft.windows.utility"`, `publisherName: "Scorpion AI"`.
- Build targets: portable Windows (`dist/Scorpion.exe`), Windows NSIS installer (`dist/Scorpion-Setup.exe`), macOS (`.dmg`/`.zip`), Linux (`AppImage`), using `assets/scorpion.ico` and `assets/scorpion.png`.
- Scripts: `start`, `start:hidden`, `dev`, `test`, `build`, `build:win`, `build:installer`, `build:mac`, `build:linux`.

### `src/main.js`

- Minimal Electron entrypoint (`require('./main-process/start-application')` -> `startApplication()`).

### `src/config.js`

- Single source of truth for static defaults:
  - AI providers (`gemini`, `openai-compatible`, `ollama`, `antigravity`, `opencode`, `codex`, `claude-code`) and default failover priority (`antigravity` first).
  - Gemini model catalog & OpenAI-compatible / Ollama defaults (`http://localhost:11434`, `llama3.2`).
  - AssemblyAI speech models (`universal-streaming-english`, `universal-streaming-multilingual`).
  - Supported programming languages (`Python`, `Java`, `JavaScript`, `TypeScript`, `C++`, `Go`, `Rust`, `C#`, `Kotlin`).
  - All keyboard shortcut definitions (`Alt+Shift+T`, `Q`, `S`, `A`, `E`, `G`, `N`, `I`, `C`, `P`, `D`, `M`, `H`, `V`, `X`, arrows, presets `1`–`4`).

### `src/bootstrap/environment.js`

- Normalizes runtime behavior flags (`HIDE_FROM_SCREEN_CAPTURE`, `START_HIDDEN`, `MAX_SCREENSHOTS`, `SCREENSHOT_DELAY`, `NODE_ENV`, `NODE_OPTIONS`).
- Resolves `.env` paths cleanly across source and packaged runs without requiring API keys in `.env`.

### `scripts/`

- `run-electron.js` — Launches Electron cleanly for development/runtime.
- `run-build.js` — Clears `ELECTRON_RUN_AS_NODE`, infers host target (`win`/`mac`/`linux`), and invokes `electron-builder`.
- `png-to-ico.js` — Converts a 256×256+ PNG into a Windows `.ico` icon.
- `fetch-gemini-models.js` — Helper script to query available Gemini models.

---

## 2. Main Process Architecture (`src/main-process/`)

### `start-application.js`

- Application composition root: creates core services, window controller, Q&A manager, optional mobile server, readiness/privacy diagnostics, IPC handlers, and lifecycle shutdown hooks.

### `startup-logging.js`

- Configures main-process console + file diagnostics cleanly.

### `features/window/`

- `window-constants.js` — Default/minimum overlay dimensions, opacity bounds (`1/10`–`10/10`), and compact privacy opacity thresholds (`STEALTH_WINDOW_OPACITY`).
- `window-controller.js` — Window lifecycle, positioning, size presets (`Alt+Shift+1..4`), arrow movement (`Alt+Shift+Left/Right/Up/Down`), click-through pass-through mode (`Alt+Shift+P`), dock-to-top bar (`Alt+Shift+D`), compact/quick-hide visibility controls, and screen-share exclusion toggling (`HIDE_FROM_SCREEN_CAPTURE`).

### `features/assistant/`

- `gemini-runtime.js` — Multi-provider AI execution, warm-daemon preference & sequential failover across configured providers, request cancellation, and prompt assembly delegation.
- `screenshot-manager.js` — Desktop screenshot capture pipeline (`Alt+Shift+S`), bounded in-memory/temp storage (`MAX_SCREENSHOTS`), and selective inclusion management.
- `ipc.js` — IPC registration for screenshots, Ask AI, Screen AI, Suggest, Notes, Insights, `/btw` quick inline queries, stream cancellation, and provider actions.

### `features/qa-history/`

- `qa-manager.js` — Real-time sync between assistant AI turns and the dedicated Q&A Companion window (`Alt+Shift+Q`), supporting structured card updates, language re-translation, undo/recall, and Markdown export.

### `features/mobile-server/`

- `server.js` & `mobile.html` — **Opt-in** companion HTTP/WebSocket viewer (`SCORPION_ENABLE_MOBILE_SERVER=true`, default port `7823`) secured with bearer token auth. Disabled by default.

### `features/settings/`

- `ipc.js` — Loads and saves Settings UI configuration, lists/refreshes local AI CLI models, and exposes pre-flight readiness & local privacy diagnostics.

### `shared/`

- `safe-send.js` — Safely dispatches IPC payloads while guarding against destroyed/closed `BrowserWindow` instances.
- `stream-forwarder.js` — Coordinates streamed token events cleanly across renderer windows.

---

## 3. Domain Services (`src/services/`)

### `services/ai/`

- `antigravity-service.js` — Local Antigravity CLI (`agy`) integration using a persistent `stream-json` warm daemon with request timeout and cancellation support.
- `opencode-service.js` — Local OpenCode CLI (`opencode`) integration with model discovery/caching, timeouts, and queued execution.
- `gemini-service.js` — Google Gemini SDK client supporting multi-key rotation and image/screen-context inputs.
- `openai-compatible-service.js` — Generic OpenAI-compatible chat/streaming endpoint service.
- `ollama-service.js` — Local Ollama REST integration + installed model lookup.
- `cli-agent-service.js` — External CLI agent wrapper (`codex`, `claude-code`, or custom commands).
- `prompts.js` — Domain-aware prompt builders with fast-path compaction for concise requests (`Suggest`, `/btw`) and structured technical walkthrough prompts for coding/architecture questions.
- `cli-latency-logger.js` — Timestamped timing diagnostics for spawn, first byte, first token, and total turn duration.

### `services/assembly-ai/` & `services/stt/`

- `assembly-ai/service.js` — Real-time AssemblyAI streaming WebSocket client (`universal-streaming-english`, `universal-streaming-multilingual`).
- `assembly-ai/stt-history.js` — Tracks transcribed dialogue history by channel (`system` vs `mic`).
- `assembly-ai/ipc.js` — Main-process STT lifecycle and chunk routing.
- `stt/windows-speech-service.js` & `windows-speech-worker.ps1` — Offline Windows Native Speech (`System.Speech`) fallback worker.

### `services/ocr/`, `services/state/`, `services/system/`, `services/telemetry/`

- `ocr/service.js` — Local OCR helper extracting problem text from captured screenshots (using bundled `eng.traineddata` / system OCR).
- `state/app-state.js` — Encrypted persistence for API keys and user settings via Electron `safeStorage`.
- `system/system-readiness.js` — Pre-flight checks covering AI CLIs, audio pipelines, OCR readiness, and screen-share capability.
- `telemetry/environment-audit.js` & `telemetry/session-telemetry.js` — Local privacy-posture checks (screen-capture exclusion status, encryption posture, mobile server opt-in state) and in-session latency tracking.

---

## 4. Windows & Renderer Architecture (`src/windows/`)

### `src/windows/common/`

- `stealth-cursor.js` — Shared non-focus-stealing window helper (`initInputOnlyFocus`, `isTextEditableElement`, and custom overlay pointer toggle).

### `src/windows/assistant/`

- `window.js` — Configures the compact frameless always-on-top overlay with `focusable: false` default, display protection flags, and `contextIsolation: true`.
- `preload.js` + `preload/` (`create-electron-api.js`, `actions.js`, `listeners.js`, `helpers.js`) — Explicitly scoped `window.electronAPI` bridge.
- `index.html`, `styles.css`, `renderer.js`, `pcm-capture-worklet.js`, `tauri-bridge.js`, `renderer-globals.d.ts`.
- `renderer/features/`:
  - `ai-context/` (`message-types.js`, `message-store.js`, `context-bundle.js`, `toggle-ui.js`) — Selective per-item AI context inclusion and token-budget bundling.
  - `chat/` (`chat-ui-manager.js`) — Incremental XSS-safe Markdown & code-block streaming, cancel button handling, auto-scroll gating, and `/btw` handling.
  - `layout/` (`window-adjustments.js`) — Edge resize handles and bounds updates.
  - `listeners/` (`event-listeners.js`, `ipc-listeners.js`) — Unified DOM and IPC wiring.
  - `settings/` (`shortcut-manager.js`, `settings-panel-manager.js`) — Shortcut rendering and tabbed Settings panel logic.
  - `transcription/` & `assembly-ai/` (`transcription-manager.js`, `source-state.js`, `audio-pipeline.js`, `transcript-buffer.js`) — 16 kHz audio capture, desktop loopback/mic toggles, live monitor log, and utterance buffering.

### `src/windows/qa-history/`

- `window.js`, `preload.js`, `renderer.html`, `styles.css`, `renderer.js`, `answer-formatter.js` — Dedicated Interview Q&A Companion window with **Flashcard** vs **Full Teleprompter** views, pinned **Time / Space / Pitfall** code header strips, clarifying & follow-up question chips, one-click language re-translation (`Python`, `Java`, `C++`, `TypeScript`, `Go`), search/filter pills, undo/recall, and Markdown (`.md`) export.

---

## 5. Automated Tests (`test/`)

Run all tests cleanly via Node's built-in test runner:

```bash
npm test
```

Current test suites:

- `test/ai-services.test.js` — AI provider failover, timeouts, fast-path prompts, and CLI helpers
- `test/chat-format.test.js` — Incremental streaming & XSS-safe Markdown formatting
- `test/ocr-service.test.js` — OCR extraction helper behavior
- `test/readiness-and-qa.test.js` — System readiness, privacy telemetry, and Q&A companion features
- `test/security-hardening.test.js` — `safeStorage` encryption, mobile server opt-in & token auth, environment safety
- `test/stealth-pointer.test.js` — Input-only focus & overlay pointer helpers
- `test/stt-service.test.js` — AssemblyAI & speech service buffering/state

---

## 6. Contributor Guidelines

- Add new renderer behavior under `src/windows/assistant/renderer/features/*` and keep `renderer.js` focused on module composition.
- Expose new IPC channels strictly through `src/windows/*/preload*` with matching handlers in `src/main-process/`.
- Keep provider IDs, model catalogs, language options, and keyboard shortcuts centralized in `src/config.js`.
- Update `.env.example`, `src/bootstrap/environment.js`, and `README.md` together whenever adding optional runtime environment variables.
