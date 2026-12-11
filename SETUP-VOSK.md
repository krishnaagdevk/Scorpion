# Speech Recognition Setup & Legacy Vosk Notes

> **Current Behavior:** **Scorpion** no longer requires downloading external Vosk speech models. Live transcription now runs out of the box using:
> 1. **AssemblyAI Streaming** (`universal-streaming-english` and `universal-streaming-multilingual`) via [src/services/assembly-ai/service.js](./src/services/assembly-ai/service.js), and
> 2. **Windows Native Speech (`System.Speech`)** via [src/services/stt/windows-speech-service.js](./src/services/stt/windows-speech-service.js) as a zero-key local fallback on Windows.

If you are setting up Scorpion normally, you do **not** need to follow the legacy Vosk instructions below—just configure an optional AssemblyAI API key in **Settings -> Audio & Speech** (or rely on Windows Speech offline).

---

## Active Speech Configuration (Recommended)

1. Open Scorpion (`npm start`) and click **Settings**.
2. Go to the **Audio & Speech** tab.
3. *(Optional)* Enter your **AssemblyAI API Key** and select your preferred model (`universal-streaming-english` or `universal-streaming-multilingual`).
4. Click **Save Settings**, then press **`Alt+Shift+T`** (or click the waveform toggle) to start microphone and/or desktop loopback transcription.

### System Audio Tip (Windows)
- Scorpion uses Electron desktop loopback (`src/windows/assistant/renderer/features/assembly-ai/audio-pipeline.js`) to capture system audio directly without extra virtual cable drivers in most setups.
- If system playback fails on a specific audio device, verify Windows sound output settings and microphone privacy permissions under **Settings -> Privacy & security -> Microphone**.

---

## Legacy Reference: Older Vosk Prototype

Earlier versions of the project bundled offline Vosk (`vosk-koffi`) models under a `models/` directory, and some legacy IPC channel names (`onVoskStatus`, `onVoskPartial`, `onVoskFinal`, `onVoskError`, `onVoskStopped`) remain in preload/renderer code for backward-compatible event wiring.

- Vosk dependencies and model downloads are **deprecated and not used** by the active transcription runtime.
- Do not commit large binary speech models into Git if experimenting locally (`models/` is unnecessary for production builds).
