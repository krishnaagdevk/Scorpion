<div align="center">

# 🕵️‍♂️ OpenCluely 2.0
### Private, Seamless AI Assistant for Live Meetings & Coding Sessions

[![GitHub stars](https://img.shields.io/github/stars/TechyCSR/OpenCluely?style=for-the-badge&logo=github&color=38bdf8)](https://github.com/TechyCSR/OpenCluely/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/TechyCSR/OpenCluely?style=for-the-badge&logo=github&color=a855f7)](https://github.com/TechyCSR/OpenCluely/network)
[![GitHub issues](https://img.shields.io/github/issues/TechyCSR/OpenCluely?style=for-the-badge&color=22c55e)](https://github.com/TechyCSR/OpenCluely/issues)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](https://opensource.org/licenses/MIT)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=for-the-badge)](CONTRIBUTING.md)

**A private AI assistant that stays out of your way: seamless, local-first, and built for uninterrupted workflow.**  
> Screen-capture exclusion (`WDA_EXCLUDEFROMCAPTURE`, Windows 10 2004+) keeps the overlay out of most window/screen sharing, but it does not cover every capture path (e.g. a camera pointed at the screen, hardware/HDMI capture, or remote-desktop and proctoring tools that capture differently). Test with your own meeting app and follow the rules of the meeting, interview or exam you are in.  
Powered by **Google Antigravity (Gemini 3.8 Flash Low)**, **AssemblyAI Streaming STT**, **Windows Native Speech**, and an intelligent **Dual-Window Teleprompter**.

[Features](#-key-superpowers) • [Why OpenCluely?](#-why-opencluely) • [Shortcuts](#-global-keyboard-shortcuts) • [Quick Start](#-quick-start) • [Architecture](#-architecture) • [Contributing](#-contributing)

---

<img width="1137" alt="OpenCluely HUD & Teleprompter Interface" src="https://github.com/user-attachments/assets/b9250f36-5623-45da-ab8e-8265ee079e92" />
<img width="1137" alt="OpenCluely Q&A Teleprompter & Code Solver" src="https://github.com/user-attachments/assets/68c14d18-fcb3-4ee5-9f98-d137b744156e" />

</div>

---

## ⚡ Why OpenCluely?

| Focus | What you get |
| :--- | :--- |
| **Seamless** | Click-through **Ghost Mode** (`Alt+Shift+P`) lets you keep typing in your editor while answers float above it. No resize borders, no cursor changes, no focus stealing. |
| **Private** | Local-first. API keys are encrypted with the OS keychain (`safeStorage`). The phone companion binds to `127.0.0.1` by default and requires a token. Windows are excluded from most screen-share capture. |
| **Uninterrupted** | Automatic failover across AI providers and models, with a cooldown for providers that just failed. Request timeouts keep a hung endpoint from freezing the queue. Offline speech fallback needs no API key. |
| **Free to run** | Open-source. Works with the local Antigravity CLI, OpenCode free models, Ollama, any OpenAI-compatible endpoint, or your own Gemini keys. |

---

## 🚀 Key Superpowers

### 👻 1. Ghost Mode: Work Without Switching Windows (`Alt+Shift+P`)
* **The Problem:** Floating overlays swallow clicks and keystrokes, so you keep alt-tabbing and moving windows to get at your editor, terminal or notes.
* **The Solution:** Press `Alt+Shift+P`. Both windows pass mouse and keyboard input straight through to the app underneath. Read the answer, keep typing, never break flow.

### 🪟 2. Dual-Window Teleprompter Companion (`Alt+Shift+Q`)
* Keeps your primary controls minimal while routing questions and answers to a dedicated **Q&A Companion Window**.
* **Visual Teleprompter Parsing:** Extracts the target question, highlights a concise **"Say This"** box, tags Time & Space complexity, and formats runnable code blocks with 1-click copy.
* **Instant Redo/Recall Buffer:** Remove items with one click and restore them with `↺ Recall`.

### 🔁 3. Reliable, Uninterrupted AI
* **Auto-routing and failover** across Antigravity, OpenCode, Gemini keys, Ollama, OpenAI-compatible endpoints, Codex and Claude Code. A failing provider moves to the back of the line, so you stop paying its timeout on every request.
* **Clean streaming:** if a provider fails mid-answer, the partial text is cleared and the fallback restarts, so you never see duplicated output.
* Zero paid API keys needed with the local Antigravity CLI (`agy`).

### 🛡️ 4. Privacy & Low-Profile Design
* **Capture exclusion:** `WDA_EXCLUDEFROMCAPTURE` hides the windows from most screen-share and window capture. It is best-effort, not a guarantee (see the note at the top).
* **Local-first secrets:** API keys are encrypted at rest with the OS keychain. The mobile server is bound to localhost with token auth and remote clear disabled by default.
* **Quiet UI:** no DWM resize margins (`resizable: false`), in-app tooltips instead of native ones, and a consistent arrow cursor so the overlay doesn't flicker or draw attention.

### 📱 5. Mobile Companion (`:7823`)
* Runs a local HTTP + WebSocket server exposing a clean mobile interface.
* Control the assistant entirely from your smartphone: trigger screenshots, ask AI, or check answers without touching the desktop or leaving your current window.

### 🩺 6. Pre-Flight System Readiness Diagnostics
* 1-click automated diagnostic check verifying:
  1. Antigravity CLI status & model connectivity
  2. Windows Display Protection (`WDA_EXCLUDEFROMCAPTURE`)
  3. Audio loopback & microphone permissions
  4. Speech-to-text fallback engines
  5. Workspace & cache integrity

---

## ⌨️ Global Keyboard Shortcuts

All shortcuts are globally registered and customizable in `src/config.js`:

| Shortcut | Action | Description |
| :--- | :--- | :--- |
| **`Alt+Shift+P`** | **Toggle Ghost Mode** | **Pass mouse clicks & typing directly to VS Code / Notepad through HUD** |
| **`Alt+Shift+D`** | **Dock to Top** | **Snap HUD into a slim 34px ribbon above your code editor** |
| **`Alt+Shift+Q`** | **Toggle Q&A Window** | **Show/hide the secondary teleprompter companion window** |
| **`Alt+Shift+A`** | **Ask AI** | **Generate full-depth answer from transcript, context, & screenshots** |
| **`Alt+Shift+E`** | **Screen AI** | **Analyze enabled screen captures (code questions, LeetCode, diagrams)** |
| **`Alt+Shift+G`** | **Suggest** | **Generate immediate 2–4 sentence speakable answer for the current topic** |
| **`Alt+Shift+N`** | **Meeting Notes** | **Generate structured meeting summary, decisions, and action items** |
| **`Alt+Shift+H`** | **Toggle Stealth** | **Switch opacity between visible mode and deep stealth mode** |
| **`Alt+Shift+X`** | **Emergency Hide** | **Instantly drop window opacity to 1% in an emergency** |
| **`Alt+Shift+1`..`4`** | **Size Presets** | **Instantly resize HUD without using the mouse** |
| **`Alt+Shift+Left/Right/Up/Down`** | **Reposition HUD** | **Move overlay to different screen quadrants** |

---

## 🛠️ Quick Start

### Prerequisites
- **OS:** Windows 10/11 (64-bit)
- **Node.js:** `20.x` (Recommended: `20.20.1`)
- **npm:** `10+`

### Installation

```powershell
# 1. Clone repository
git clone https://github.com/TechyCSR/OpenCluely.git
cd OpenCluely

# 2. Install dependencies
npm ci

# 3. Copy environment configuration
Copy-Item .env.example .env
```

### Run in Development

```powershell
# Standard launch
npm start

# Development mode with full logging
npm run dev

# Background start mode
npm run start:hidden
```

### Build Standalone Executable (Recommended for Daily Use)

For everyday interviews, build the stealth portable `.exe`:

```powershell
npm run build:win
```

This packages the entire application into a single standalone executable at:
```text
dist/GoogleChrome.exe
```
*(The binary is intentionally disguised as Google Chrome to prevent process inspection or task manager curiosity).*

---

## 📂 Project Architecture

```text
src/
├── bootstrap/             Environment loading, validation, and persistence
├── config.js              Central source of truth (models, languages, shortcuts)
├── main-process/          Electron lifecycle, IPC registration, stealth window management
│   ├── features/
│   │   ├── assistant/     Main HUD IPC handlers & state bridge
│   │   ├── mobile-server/ Remote mobile companion server (port 7823)
│   │   ├── qa-history/    Secondary Q&A companion window controller & persistence
│   │   ├── screenshot/    Hardware anti-capture screenshot manager
│   │   └── window/        Stealth window controller & pass-through event router
├── services/
│   ├── ai/                Antigravity service, Gemini streaming, prompt engineering
│   ├── assembly-ai/       Streaming STT service with Windows Speech fallback
│   ├── ocr/               Image parsing and supplemental context extractor
│   ├── state/             Encrypted session state persistence
│   └── system/            Pre-flight system readiness diagnostic suite
└── windows/
    ├── assistant/         Main compact HUD interface (HTML/CSS/JS + Preload)
    └── qa-history/        Dedicated Q&A Teleprompter Companion window (HTML/CSS/JS)
```

---

## 🤝 Contributing

We welcome contributions from developers worldwide! Whether you want to add new AI providers, improve cross-platform audio support, or refine the teleprompter UI, check out our [Contributing Guide](CONTRIBUTING.md).

1. Fork [TechyCSR/OpenCluely](https://github.com/TechyCSR/OpenCluely)
2. Create your feature branch (`git checkout -b feat/amazing-feature`)
3. Ensure tests pass (`npm test`)
4. Commit your changes (`git commit -m 'feat: add amazing feature'`)
5. Push to the branch (`git push origin feat/amazing-feature`)
6. Open a Pull Request

---

## 👤 Author & Maintainer

**TechyCSR (Tushar)**
- **GitHub:** [@TechyCSR](https://github.com/TechyCSR)
- **Repository:** [https://github.com/TechyCSR/OpenCluely](https://github.com/TechyCSR/OpenCluely)

*If this project helped you crack your technical interview or ace your live meeting, please give it a ⭐ star on GitHub!*

---

## 📈 Star History

[![Star History Chart](https://api.star-history.com/svg?repos=TechyCSR/OpenCluely&type=Date)](https://star-history.com/#TechyCSR/OpenCluely&Date)

---

## ⚖️ License & Disclaimer

Distributed under the **MIT License**. See `LICENSE` for details.

> **Disclaimer:** OpenCluely is designed as an assistive productivity tool for meetings, mock interviews, and technical preparation. Please ensure you comply with all local laws, platform terms of service, and company policies regarding audio recording and AI assistance.
