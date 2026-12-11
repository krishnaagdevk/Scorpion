# Scorpion Codebase Function Index

Quick-reference map of entrypoints, modules, exported functions/classes, scripts, and tests to minimize file scanning in future sessions.

## Commands & Architecture
- **Run**: `npm start` (`--start-hidden` via `start:hidden`, `--enable-logging` via `dev`)
- **Test**: `npm test` (`node --test test/*.test.js`)
- **Build**: `npm run build` (`build:win`, `build:installer`, `build:mac`, `build:linux`)
- **Architecture**: `src/main.js` calls `startApplication()` in `src/main-process/start-application.js`, which bootstraps env/state, creates AI/STT/OCR/QA/screenshot services, registers IPC handlers, opens the Assistant (`src/windows/assistant/`) and Q&A History (`src/windows/qa-history/`) windows, and optionally starts the Mobile Companion Server.

## Entrypoints, Config & Bootstrap
- `src/main.js` — Electron entrypoint; calls `startApplication()`.
- `src/main-process/start-application.js` — `startApplication()` wires app lifecycle, services, IPC, windows, and mobile server.
- `src/config.js` — App constants, AI/STT provider configs, models, languages, and keyboard shortcuts.
- `src/bootstrap/environment.js` — `normalizeGeminiApiKeys`, `getEnvPath`, `parseBoolean`, `parsePositiveInteger`, `normalizeApplicationEnvironment`, `syncProcessEnvironment`, `validateRequiredEnvironment`, `loadApplicationEnvironment`, `buildEnvironmentFileContent`, `saveApplicationEnvironment`.
- `src/main-process/startup-logging.js` — `logStartupConfiguration`.
- `src/main-process/shared/safe-send.js` — `createSafeSender` (safe `webContents.send` wrapper).

## Main-Process Features
- **Window Management**
  - `src/main-process/features/window/window-controller.js` — `createWindowController()` (creation, show/hide, opacity, click-through, resize, global shortcuts).
  - `src/main-process/features/window/window-constants.js` — `WINDOW_DEFAULT_WIDTH`, `WINDOW_DEFAULT_HEIGHT`, `WINDOW_MIN_WIDTH`, `WINDOW_MIN_HEIGHT`, `WINDOW_OPACITY_LEVEL_MIN`, `WINDOW_OPACITY_LEVEL_MAX`, `DEFAULT_WINDOW_OPACITY_LEVEL`, `STEALTH_WINDOW_OPACITY`.
- **Assistant & Screenshots**
  - `src/main-process/features/assistant/gemini-runtime.js` — `normalizeGeminiApiKeys`, `buildUniqueCandidateList`, `createGeminiRuntime()` (provider/model routing & failover).
  - `src/main-process/features/assistant/ipc.js` — `registerAssistantIpc()`.
  - `src/main-process/features/assistant/screenshot-manager.js` — `createScreenshotManager()` (capture, resize, image parts).
- **Q&A History**
  - `src/main-process/features/qa-history/qa-manager.js` — `createQaManager()` (persists `qa-history.json` under `app.getPath('userData')/cache/`).
- **Settings**
  - `src/main-process/features/settings/ipc.js` — `registerSettingsIpc()`.
- **Mobile Companion Server**
  - `src/main-process/features/mobile-server/server.js` — `createMobileServer()` (binds `127.0.0.1:7823` by default, bearer token auth on HTTP/WS, `allowRemoteClear` disabled by default).
  - `src/main-process/features/mobile-server/mobile.html` — Mobile companion web UI.

## Services
- **AI Providers (`src/services/ai/`)**
  - `prompts.js` — `buildProfileContext`, `getCodeFenceLanguage`, `buildProgrammingLanguagePreference`, `buildLanguageBestPractices`, `buildCoreDirective`, `buildAskAiSessionPrompt`, `buildScreenshotAnalysisPrompt`, `buildSuggestResponsePrompt`, `buildMeetingNotesPrompt`, `buildInsightsPrompt`, `buildFollowUpEmailPrompt`, `buildAnswerQuestionPrompt`, `buildCodeTranslatePrompt`.
  - `gemini-service.js` — `GeminiService`.
  - `antigravity-service.js` — `AntigravityService`, `isAntigravityInstalled`, `fetchAntigravityModels`, `parseAntigravityModelsOutput`, `resolveAgyCommand`.
  - `opencode-service.js` — `OpenCodeService`, `isOpenCodeInstalled`, `fetchOpenCodeModels`, `parseOpenCodeModelsOutput`, `extractTextFromOpenCodeJsonEvent`.
  - `opencode-installer.js` — `getOpenCodeInstallDir`, `getOpenCodeBinaryName`, `getOpenCodeConfigDir`, `getNpmPackageForPlatform`, `resolveOpenCodeCommand`, `isCmdWrapper`, `isOpenCodeInstalled`, `initializeOpenCodeConfig`, `extractBinaryFromTarGz`, `installOpenCode`, `ensureOpenCodeReady`.
  - `openai-compatible-service.js` — `OpenAiCompatibleService`, `buildChatCompletionsUrl`, `DEFAULT_OPENAI_COMPAT_BASE_URL`, `DEFAULT_OPENAI_COMPAT_MODEL`.
  - `ollama-service.js` — `OllamaService`.
  - `cli-agent-service.js` — `CliAgentService`, `isCliAgentInstalled`, `CLI_AGENTS`.
  - `cli-latency-logger.js` — `createTurnTimer`, `attachTurnControls`, `getLatencyMetrics`, `resetLatencyMetrics`, `DEFAULT_CLI_TIMEOUT_MS`.
- **STT / Audio**
  - `src/services/assembly-ai/service.js` — `createAssemblyAiService()`.
  - `src/services/assembly-ai/ipc.js` — `registerAssemblyAiIpc()`.
  - `src/services/assembly-ai/stt-history.js` — `normalizeSttSource`, `normalizeTranscriptForMerge`, `mergeTranscriptText`, `createSttHistoryManager()`.
  - `src/services/stt/windows-speech-service.js` — `WindowsSpeechService` (spawns `src/services/stt/windows-speech-worker.ps1`).
- **OCR, State & Diagnostics**
  - `src/services/ocr/service.js` — `getCreateWorker`, `createOcrService()`.
  - `src/services/state/app-state.js` — `getDefaultAppState`, `getAppStatePath`, `loadAppState`, `saveAppState`, `sanitizeAppState` (`safeStorage` encryption for API keys).
  - `src/services/system/system-readiness.js` — `checkScreenProtection`, `runAllReadinessChecks`.
- **Telemetry (`src/services/telemetry/`)**
  - `environment-audit.js` — `runPrivacyAudit()` (audits capture protection, mobile server exposure, pointer mode, and history retention).
  - `session-telemetry.js` — `createSessionTelemetry()` (in-memory-only session counters and audit snapshot).

## Windows, Preload & Renderer (`src/windows/`)
- **Assistant Window (`src/windows/assistant/`)**
  - `window.js` — `createAssistantWindow()` (loads `renderer.html`).
  - `renderer.html`, `index.html`, `styles.css` — Assistant UI markup & styles (`index.html` includes `tauri-bridge.js`).
  - `tauri-bridge.js` — Tauri v2 / Electron `window.electronAPI` compatibility bridge.
  - `pcm-capture-worklet.js` — `PcmCaptureProcessor` (`AudioWorkletProcessor` for 2048-sample PCM capture).
  - `renderer-globals.d.ts` — Global `Window.electronAPI` TypeScript declaration.
  - `preload.js` — Exposes `window.electronAPI` via `createElectronApi(ipcRenderer)`.
  - `preload/create-electron-api.js` (`createElectronApi`), `preload/actions.js` (`createInvokeActions`), `preload/listeners.js` (`createEventActions`), `preload/helpers.js` (`createEventListener`, `invokeWithFallback`).
  - `renderer.js` — Main renderer entry (`init`, toggles, pills, system checks modal).
  - `renderer/features/ai-context/context-bundle.js` — `buildFilteredAiContextBundle`.
  - `renderer/features/ai-context/message-store.js` — `createMessageStore`.
  - `renderer/features/ai-context/message-types.js` — `isTranscriptMessageType`, `isScreenshotMessageType`, `isSystemMessageType`, `isAiResponseMessageType`, `canToggleAiForMessageType`, `defaultIncludeInAiForMessageType`, `contextLineForMessage`, `summaryLineForMessage`.
  - `renderer/features/ai-context/toggle-ui.js` — `updateMessageAiToggleUi`.
  - `renderer/features/assembly-ai/audio-pipeline.js` — `createAudioPipeline` (uses `pcm-capture-worklet.js`).
  - `renderer/features/assembly-ai/source-state.js` — `normalizeSource`, `sourceLabel`, `createTranscriptionSourceState`.
  - `renderer/features/assembly-ai/transcript-buffer.js` — `createTranscriptBufferManager`.
  - `renderer/features/chat/chat-ui-manager.js` — `createChatUiManager`.
  - `renderer/features/layout/window-adjustments.js` — `createWindowAdjustmentManager`.
  - `renderer/features/listeners/event-listeners.js` — `setupEventListeners`.
  - `renderer/features/listeners/ipc-listeners.js` — `setupIpcListeners`.
  - `renderer/features/settings/settings-panel-manager.js` — `createSettingsPanelManager`.
  - `renderer/features/settings/shortcut-manager.js` — `createShortcutManager`.
  - `renderer/features/transcription/transcription-manager.js` — `createTranscriptionManager`.
- **Q&A History Window (`src/windows/qa-history/`)**
  - `window.js` — `createQaHistoryWindow()` (loads `renderer.html`).
  - `preload.js` — Exposes `window.qaApi` IPC bridge.
  - `answer-formatter.js` — `formatAnswerContent`, `extractQuestionChips`, `extractPinnedCodeSummary`, `extractTranslatedCodeBlock`, `normalizeCodeLanguage`, `TRANSLATE_LANGUAGES`.
  - `renderer.html`, `renderer.js`, `styles.css` — Q&A recall window UI, streaming chunk listeners, chips, pinned code headers, language re-translation, and export/clear controls.
- **Common**
  - `src/windows/common/stealth-cursor.js` — `initStealthCursor`, `initInputOnlyFocus`, `isTextEditableElement`.

## Scripts (`scripts/`)
- `scripts/run-electron.js` — Strips `ELECTRON_RUN_AS_NODE` before spawning Electron.
- `scripts/run-build.js` — Strips `ELECTRON_RUN_AS_NODE` and invokes `electron-builder` with platform defaults.
- `scripts/fetch-gemini-models.js` — Queries Gemini API for supported `generateContent` models using `.env` keys.
- `scripts/png-to-ico.js` — `convertPngToIco()` utility for Windows app icon generation.

## Tests (`npm test` -> `node --test test/*.test.js`)
- `test/ai-services.test.js` — AI provider config, routing, failover, prompt builders.
- `test/chat-format.test.js` — Response formatting & markdown repair.
- `test/ocr-service.test.js` — OCR extraction & missing-file handling.
- `test/readiness-and-qa.test.js` — Readiness checks, QA manager, window controller.
- `test/security-hardening.test.js` — Mobile server auth/bind, `safeStorage` encryption, Windows build check, `userData` QA history.
- `test/stealth-pointer.test.js` — Pointer shortcuts & cursor client module.
- `test/stt-service.test.js` — `WindowsSpeechService` & AssemblyAI fallback.
