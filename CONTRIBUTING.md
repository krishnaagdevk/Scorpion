# Contributing to Scorpion

Thank you for helping improve **Scorpion**—an AI-powered Technical Interview Prep & Meeting Co-Pilot focused on developer productivity, live speech understanding, and local-first privacy.

---

## Core Engineering Principles

1. **Distraction-Free Workspace Ergonomics**
   - Avoid stealing keyboard focus from the user's primary editor unless interacting directly with an editable input (`initInputOnlyFocus`).
   - Support compact dockable layouts, clean visual hierarchy, and reliable pass-through navigation.
2. **Modular Electron Boundaries**
   - Keep orchestration inside `src/main-process/` and reusable domain logic inside `src/services/`.
   - Keep renderer feature logic under `src/windows/assistant/renderer/features/*` rather than bloating `renderer.js`.
   - Maintain strict `contextIsolation` and expose only explicit preload APIs via `src/windows/assistant/preload/*` and `src/windows/qa-history/preload.js`.
3. **Single Source of Truth (`src/config.js`)**
   - Register keyboard shortcuts, AI provider IDs/order, supported languages, and default models in `src/config.js` so main process, preload, and UI stay synchronized.
4. **Privacy-First Local Security**
   - Store credentials only via `src/services/state/app-state.js` (`safeStorage`), never plaintext secrets in packaged outputs or `.env` templates.
   - Keep companion network listeners disabled unless explicitly enabled by user opt-in, and always gate access with strong authentication tokens.
5. **Reliability Under Latency**
   - Every external AI/CLI execution path should enforce timeouts, support clean cancellation/failover, and avoid blocking UI rendering on long streams.

---

## Local Development Setup

### Prerequisites
- Node.js 18+
- Git
- Windows 10/11 (primary desktop target), macOS, or Linux

### Getting Started

```bash
git clone https://github.com/krishnaagdevk/Scorpion.git
cd Scorpion
npm ci
npm start
```

Run in development mode:

```bash
npm run dev
```

Run the test suite:

```bash
npm test
```

---

## Repository Structure

- `src/main.js` — Electron entrypoint
- `src/config.js` — Shortcuts, AI providers, default models, and supported languages
- `src/bootstrap/environment.js` — Runtime environment parsing & normalization
- `src/main-process/` — Window lifecycle, assistant AI runtime, Q&A companion, settings & IPC
- `src/services/` — AI providers (`antigravity`, `opencode`, `gemini`, `ollama`, `openai-compatible`, `cli-agent`), STT (`assembly-ai`, `windows-speech-service`), OCR, `safeStorage` state, readiness checks & telemetry
- `src/windows/` — Overlay assistant window, Interview Q&A Companion window, and shared helpers
- `scripts/` — Electron launcher, cross-platform build runner, icon conversion & model listing scripts
- `test/` — Automated Node.js test suite (`npm test`)

---

## Making Common Changes

### Adding or Updating an AI Provider
1. Implement the service under `src/services/ai/`.
2. Enforce request timeouts, clean process teardown on cancellation, and structured error propagation.
3. Register the provider ID and defaults in `src/config.js`.
4. Wire provider selection/failover in `src/main-process/features/assistant/gemini-runtime.js`.
5. Add unit tests under `test/`.

### Adding a Keyboard Shortcut
1. Add the shortcut definition (`id`, `buttonLabel`, `description`, `accelerator`) in `src/config.js`.
2. Handle its main-process registration in `src/main-process/features/window/window-controller.js` or renderer shortcut handling in `src/windows/assistant/renderer/features/settings/shortcut-manager.js`.
3. Update the shortcut table in `README.md`.

### Modifying Renderer Features
1. Implement isolated feature modules in `src/windows/assistant/renderer/features/*` or `src/windows/qa-history/`.
2. Expose required IPC methods safely through `preload/`.
3. Keep DOM updates incremental and XSS-safe (never inject unescaped user or model HTML directly without sanitization).

---

## Pull Request Checklist

- [ ] Code follows existing formatting and modular boundaries (`src/main-process/`, `src/services/`, `src/windows/`).
- [ ] All automated tests pass (`npm test`).
- [ ] New shortcuts, env vars, or user-facing features are documented in `README.md` / `notes.md`.
- [ ] No API keys, `.env` secrets, or local build artifacts (`dist/`) are committed.
- [ ] PR summary clearly explains the problem solved, design approach, and verification steps.
