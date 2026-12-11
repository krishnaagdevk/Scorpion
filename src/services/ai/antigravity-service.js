// ============================================================================
// ANTIGRAVITY CLI AI SERVICE - Open-Cluely AI Assistant
// ============================================================================
// Routes AI requests through the locally installed Antigravity CLI (agy).
// Implements persistent warm daemon (stream-json) for ultra-fast, zero-cold-boot
// token streaming in live interviews.
// ============================================================================

const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { buildChildEnv } = require('./safe-spawn');

const ISOLATED_AGY_WORKSPACE = path.join(os.tmpdir(), 'app-agy-workspace');
if (!fs.existsSync(ISOLATED_AGY_WORKSPACE)) {
  try {
    fs.mkdirSync(ISOLATED_AGY_WORKSPACE, { recursive: true });
  } catch (e) {}
}
const {
  resolveProgrammingLanguage,
  getDefaultAntigravityModel,
  resolveAntigravityModel,
  setDiscoveredAntigravityModels
} = require('../../config');
const {
  buildAnswerQuestionPrompt,
  buildAskAiSessionPrompt,
  buildFollowUpEmailPrompt,
  buildInsightsPrompt,
  buildMeetingNotesPrompt,
  buildScreenshotAnalysisPrompt,
  buildSuggestResponsePrompt
} = require('./prompts');
const {
  DEFAULT_CLI_TIMEOUT_MS,
  DEFAULT_DAEMON_INIT_TIMEOUT_MS,
  attachTurnControls,
  createTurnTimer
} = require('./cli-latency-logger');

function resolveAgyCommand() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    if (localAppData) {
      const defaultAgyPath = path.join(localAppData, 'agy', 'bin', 'agy.exe');
      if (fs.existsSync(defaultAgyPath)) {
        return defaultAgyPath;
      }
    }
  }
  // Official macOS/Linux installer puts agy in ~/.local/bin, which a running app may not have on PATH yet.
  if (process.platform !== 'win32') {
    const localBin = path.join(os.homedir(), '.local', 'bin', 'agy');
    if (fs.existsSync(localBin)) {
      return localBin;
    }
  }
  return 'agy';
}

class AntigravityService {
  constructor(options = {}) {
    this.programmingLanguage = resolveProgrammingLanguage(options.programmingLanguage);
    this.modelName = resolveAntigravityModel(options.modelName || getDefaultAntigravityModel());
    this.conversationHistory = [];
    this.maxHistoryLength = 20;
    this.requestQueue = [];
    this.isProcessing = false;
    this.lastRequestTime = 0;
    this.minRequestInterval = 0;
    this.maxRetries = 2;

    // Interface compat
    this.dailyTokenCount = 0;
    this.maxDailyTokens = Infinity;
    this.lastResetTime = Date.now();
    this.apiKey = '';
    this.baseUrl = '';
    this.agyCmd = resolveAgyCommand();
    this.timeoutMs = options.timeoutMs;
    this.daemonInitTimeoutMs = options.daemonInitTimeoutMs || DEFAULT_DAEMON_INIT_TIMEOUT_MS;
    this.activeControllers = new Set();

    // Persistent Warm Daemon State for Instant Responses
    this.daemonProcess = null;
    this.daemonReady = false;
    this.daemonInitPromise = null;
    this.activeTurn = null;
    this.isWarm = false;
    this.warmupInFlight = false;

    console.log(`AntigravityService initialized using binary: ${this.agyCmd} (model: ${this.modelName})`);

    // Warm up the persistent daemon in background on startup (skip in unit test runs)
    const isTestRun = process.env.NODE_ENV === 'test' || process.execArgv.includes('--test') || process.argv.some((arg) => arg.endsWith('.test.js'));
    if (!isTestRun) {
      this._ensureDaemon().catch((err) => {
        console.warn('[Antigravity] Daemon background warmup notice:', err.message);
      });
    }
  }

  updateConfiguration(options = {}) {
    const previousLang = this.programmingLanguage;
    const nextLang = resolveProgrammingLanguage(options.programmingLanguage ?? this.programmingLanguage);
    const langChanged = nextLang !== previousLang;
    this.programmingLanguage = nextLang;

    const previousModel = this.modelName;
    const nextModel = resolveAntigravityModel(options.modelName ?? this.modelName);
    const modelChanged = nextModel !== previousModel;
    this.modelName = nextModel;

    if (modelChanged) {
      this._killDaemon();
      this._ensureDaemon().catch(() => {});
    }

    return { apiKeyChanged: false, modelChanged, programmingLanguageChanged: langChanged };
  }

  isQuotaExhaustedError() { return false; }
  isAuthenticationError() { return false; }

  isRetryableError(error) {
    const msg = String(error?.message || '');
    return msg.includes('ENOENT') || msg.includes('spawn') || msg.includes('ECONNRESET');
  }

  cancelActiveRequest() {
    for (const controller of [...this.activeControllers]) {
      try {
        controller.abort();
      } catch (_) {}
    }
    this.activeControllers.clear();
    if (this.activeTurn) {
      this._killDaemon();
    }
  }

  _killDaemon() {
    if (this.daemonProcess && !this.daemonProcess.killed) {
      try {
        this.daemonProcess.kill();
      } catch (e) {}
    }
    this.daemonProcess = null;
    this.daemonReady = false;
    this.daemonInitPromise = null;
    this.isWarm = false;
    this.warmupInFlight = false;
    if (this.activeTurn) {
      this.activeTurn.reject(new Error('Antigravity daemon terminated for reconfiguration'));
      this.activeTurn = null;
    }
  }

  _ensureDaemon() {
    if (this.daemonProcess && !this.daemonProcess.killed && this.daemonReady) {
      return Promise.resolve(this.daemonProcess);
    }

    if (this.daemonInitPromise) {
      return this.daemonInitPromise;
    }

    this.daemonInitPromise = new Promise((resolve, reject) => {
      const daemonTimer = createTurnTimer({ provider: 'antigravity', mode: 'daemon-init', model: this.modelName });
      let initSettled = false;
      let initControls = { cleanup: () => {} };
      try {
        const args = [];
        if (this.modelName && this.modelName !== 'antigravity') {
          args.push('--model', this.modelName);
        }
        args.push(
          '--dangerously-skip-permissions',
          '--input-format', 'stream-json',
          '--output-format', 'stream-json',
          '--disable-slash-commands'
        );
        if (this.modelName && !/(?:-low|-medium|-high|-xhigh)$/i.test(this.modelName)) {
          args.push('--effort', 'low');
        }

        const child = spawn(this.agyCmd, args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          cwd: ISOLATED_AGY_WORKSPACE,
          shell: false,
          windowsHide: true,
          env: buildChildEnv()
        });
        daemonTimer.markSpawned();

        this.daemonProcess = child;
        this.daemonReady = false;
        let stdoutBuffer = '';

        const failInit = (err) => {
          if (initSettled) return;
          initSettled = true;
          initControls.cleanup();
          daemonTimer.finish({ success: false, error: err });
          this.daemonReady = false;
          this.daemonProcess = null;
          this.daemonInitPromise = null;
          try { child.kill(); } catch (_) {}
          reject(err);
        };

        initControls = attachTurnControls({
          timeoutMs: this.daemonInitTimeoutMs,
          fallbackTimeoutMs: DEFAULT_DAEMON_INIT_TIMEOUT_MS,
          onTimeout: (err) => failInit(err),
          onAbort: (err) => failInit(err)
        });

        child.stdout.on('data', (chunk) => {
          daemonTimer.markFirstByte();
          stdoutBuffer += chunk.toString();
          const lines = stdoutBuffer.split('\n');
          stdoutBuffer = lines.pop(); // keep partial trailing line

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const data = JSON.parse(trimmed);
              this._handleDaemonMessage(data);
              if (data.event === 'init') {
                initSettled = true;
                initControls.cleanup();
                daemonTimer.markFirstToken();
                daemonTimer.finish({ success: true });
                this.daemonInitPromise = null;
                this.warmupInFlight = false;
                this.daemonReady = true;
                this.isWarm = true;
                resolve(child);
              }
            } catch (err) {
              // Ignore non-json or fragmented logs
            }
          }
        });

        child.stderr.on('data', (chunk) => {
          const msg = chunk.toString().trim();
          if (msg && !msg.includes('error: stream input message is missing')) {
            console.warn('[Antigravity stderr]:', msg.slice(0, 160));
          }
        });

        child.on('error', (err) => {
          if (this.activeTurn) {
            this.activeTurn.reject(err);
            this.activeTurn = null;
          }
          failInit(err);
        });

        child.on('close', (code) => {
          const err = new Error(`Antigravity daemon exited with code ${code}`);
          if (this.activeTurn) {
            this.activeTurn.reject(err);
            this.activeTurn = null;
          }
          failInit(err);
        });
      } catch (err) {
        initControls.cleanup();
        daemonTimer.finish({ success: false, error: err });
        this.daemonInitPromise = null;
        reject(err);
      }
    });

    return this.daemonInitPromise;
  }

  _handleDaemonMessage(data) {
    if (this.warmupInFlight && !this.activeTurn) {
      if (data.event === 'result') {
        this.warmupInFlight = false;
        this.isWarm = true;
        this.daemonReady = true;
        console.log('[Antigravity] Daemon background warmup complete. Ready for warm-cached turns.');
      }
      return;
    }

    if (!this.activeTurn) {
      if (data.event === 'result' && !this.isWarm) {
        this.isWarm = true;
      }
      return;
    }

    if (data.event === 'step_update') {
      const step = data.step_update;
      const delta = step?.text_delta;
      if (delta) {
        this.activeTurn.timer?.markFirstToken();
        this.activeTurn.fullText += delta;
        this.activeTurn.chunkIndex += 1;
        if (!this.activeTurn.firstChunkSent) {
          this.activeTurn.firstChunkSent = true;
        }
        if (typeof this.activeTurn.onChunk === 'function') {
          this.activeTurn.onChunk({
            text: delta,
            index: this.activeTurn.chunkIndex
          });
        }
      }
    } else if (data.event === 'result') {
      const response = data.result?.response || this.activeTurn.fullText || '';
      if (data.result?.status === 'ERROR' && !response) {
        const err = new Error(data.result?.error || 'Antigravity execution failed');
        this.activeTurn.timer?.finish({ success: false, error: err });
        this.activeTurn.reject(err);
      } else {
        this.activeTurn.timer?.finish({ success: true });
        this.activeTurn.resolve(response.trim());
      }
      this.activeTurn = null;
    }
  }

  async _runDaemonTurn(prompt, request) {
    await this._ensureDaemon();
    if (!this.daemonReady || this.warmupInFlight || this.activeTurn) {
      throw new Error('Antigravity daemon busy warming up');
    }
    return new Promise((resolve, reject) => {
      const timer = createTurnTimer({ provider: 'antigravity', mode: 'daemon-turn', model: this.modelName });
      timer.markSpawned();
      const controller = new AbortController();
      this.activeControllers.add(controller);

      let settled = false;
      let controls = { cleanup: () => {} };

      const finishResolve = (val) => {
        if (settled) return;
        settled = true;
        controls.cleanup();
        this.activeControllers.delete(controller);
        resolve(val);
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        controls.cleanup();
        this.activeControllers.delete(controller);
        timer.finish({ success: false, error: err });
        reject(err);
      };

      const signal = request?.signal
        ? AbortSignal.any([controller.signal, request.signal])
        : controller.signal;

      controls = attachTurnControls({
        timeoutMs: request?.timeoutMs ?? this.timeoutMs,
        fallbackTimeoutMs: DEFAULT_CLI_TIMEOUT_MS,
        signal,
        onTimeout: (err) => {
          this.activeTurn = null;
          this._killDaemon();
          finishReject(err);
        },
        onAbort: (err) => {
          this.activeTurn = null;
          this._killDaemon();
          finishReject(err);
        }
      });

      if (controls.abortedImmediately) {
        return;
      }

      this.activeTurn = {
        prompt,
        fullText: '',
        chunkIndex: 0,
        firstChunkSent: false,
        onChunk: request?.onChunk || null,
        timer,
        resolve: finishResolve,
        reject: finishReject
      };

      const payload = JSON.stringify({
        event: 'user',
        message: { content: prompt }
      }) + '\n';

      try {
        this.daemonProcess.stdin.write(payload);
      } catch (err) {
        this.activeTurn = null;
        finishReject(err);
      }
    });
  }

  async waitForRateLimit() {
    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.minRequestInterval) {
      await new Promise(r => setTimeout(r, this.minRequestInterval - elapsed));
    }
    this.lastRequestTime = Date.now();
  }

  async processQueue() {
    if (this.isProcessing || this.requestQueue.length === 0) return;
    this.isProcessing = true;
    while (this.requestQueue.length > 0) {
      const req = this.requestQueue.shift();
      try {
        await this.waitForRateLimit();
        const result = await this._executeRequest(req);
        req.resolve(result);
      } catch (err) {
        req.reject(err);
      }
    }
    this.isProcessing = false;
  }

  async _executeRequest(request, retryCount = 0) {
    const prompt = typeof request.data === 'string'
      ? request.data
      : this._extractText(request.data);

    // Fast-path: Execute via persistent warm stream-json daemon
    try {
      return await this._runDaemonTurn(prompt, request);
    } catch (daemonError) {
      console.warn('[Antigravity] Daemon turn error, falling back to one-shot CLI:', daemonError.message);
      if (request._firstChunkSent) throw daemonError;
      if (typeof request.onChunk === 'function') {
        return await this._runStreaming(prompt, request);
      }
      return await this._run(prompt);
    }
  }

  _extractText(data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data)) {
      return data
        .filter(p => typeof p === 'string' || p?.text)
        .map(p => (typeof p === 'string' ? p : p.text))
        .join('\n');
    }
    return String(data || '');
  }

  _buildAgyArgs(prompt) {
    const args = [];
    if (this.modelName && this.modelName !== 'antigravity') {
      args.push('--model', this.modelName);
    }
    args.push('--disable-slash-commands');
    args.push('--dangerously-skip-permissions');
    if (this.modelName && !/(?:-low|-medium|-high|-xhigh)$/i.test(this.modelName)) {
      args.push('--effort', 'low');
    }

    const safePrompt = typeof prompt === 'string' && prompt.length > 20000
      ? prompt.slice(prompt.length - 20000)
      : prompt;

    args.push('--print', safePrompt, '--output-format', 'stream-json');
    return args;
  }

  async _run(prompt, options = {}) {
    return new Promise((resolve, reject) => {
      const timer = createTurnTimer({ provider: 'antigravity', mode: 'oneshot', model: this.modelName });
      const controller = new AbortController();
      this.activeControllers.add(controller);
      let stdout = '';
      let stderr = '';
      let settled = false;
      let controls = { cleanup: () => {} };

      const args = this._buildAgyArgs(prompt);
      const child = spawn(this.agyCmd, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: ISOLATED_AGY_WORKSPACE,
        shell: false,
        windowsHide: true,
          env: buildChildEnv()
      });
      timer.markSpawned();

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        controls.cleanup();
        this.activeControllers.delete(controller);
        if (err) {
          timer.finish({ success: false, error: err });
          reject(err);
        } else {
          timer.finish({ success: true });
          resolve(value);
        }
      };

      const signal = options?.signal
        ? AbortSignal.any([controller.signal, options.signal])
        : controller.signal;

      controls = attachTurnControls({
        timeoutMs: options?.timeoutMs ?? this.timeoutMs,
        fallbackTimeoutMs: DEFAULT_CLI_TIMEOUT_MS,
        signal,
        onTimeout: (err) => {
          try { child.kill(); } catch (_) {}
          finish(err);
        },
        onAbort: (err) => {
          try { child.kill(); } catch (_) {}
          finish(err);
        }
      });

      if (controls.abortedImmediately) {
        try { child.kill(); } catch (_) {}
        return;
      }

      child.on('error', (err) => {
        if (err.code === 'ENOENT') {
          finish(new Error('Antigravity CLI (agy) not found. Ensure agy is installed and in PATH.'));
        } else {
          finish(err);
        }
      });

      child.stdout.on('data', (chunk) => {
        timer.markFirstByte();
        const text = chunk.toString();
        for (const line of text.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const data = JSON.parse(trimmed);
            if (data.event === 'result') {
              stdout = data.result?.response || stdout;
              if (stdout) timer.markFirstToken();
            } else if (data.event === 'step_update' && data.step_update?.text_delta) {
              timer.markFirstToken();
              stdout += data.step_update.text_delta;
            }
          } catch (e) {
            if (!trimmed.startsWith('{')) {
              timer.markFirstToken();
              stdout += trimmed;
            }
          }
        }
      });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

      child.on('close', (code) => {
        if (code !== 0 && !stdout.trim()) {
          finish(new Error(`Antigravity CLI exited with code ${code}: ${stderr.slice(0, 300)}`));
          return;
        }
        finish(null, stdout.trim());
      });
    });
  }

  async _runStreaming(prompt, request) {
    return new Promise((resolve, reject) => {
      const timer = createTurnTimer({ provider: 'antigravity', mode: 'oneshot-stream', model: this.modelName });
      const controller = new AbortController();
      this.activeControllers.add(controller);
      let fullText = '';
      let chunkIndex = 0;
      let stderr = '';
      let stdoutBuffer = '';
      let settled = false;
      let controls = { cleanup: () => {} };

      const args = this._buildAgyArgs(prompt);
      const child = spawn(this.agyCmd, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: ISOLATED_AGY_WORKSPACE,
        shell: false,
        windowsHide: true,
          env: buildChildEnv()
      });
      timer.markSpawned();

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        controls.cleanup();
        this.activeControllers.delete(controller);
        if (err) {
          timer.finish({ success: false, error: err });
          reject(err);
        } else {
          timer.finish({ success: true });
          resolve(value);
        }
      };

      const signal = request?.signal
        ? AbortSignal.any([controller.signal, request.signal])
        : controller.signal;

      controls = attachTurnControls({
        timeoutMs: request?.timeoutMs ?? this.timeoutMs,
        fallbackTimeoutMs: DEFAULT_CLI_TIMEOUT_MS,
        signal,
        onTimeout: (err) => {
          try { child.kill(); } catch (_) {}
          finish(err);
        },
        onAbort: (err) => {
          try { child.kill(); } catch (_) {}
          finish(err);
        }
      });

      if (controls.abortedImmediately) {
        try { child.kill(); } catch (_) {}
        return;
      }

      child.on('error', (err) => {
        if (err.code === 'ENOENT') {
          finish(new Error('Antigravity CLI (agy) not found. Ensure agy is installed and in PATH.'));
        } else {
          finish(err);
        }
      });

      child.stdout.on('data', (chunk) => {
        timer.markFirstByte();
        stdoutBuffer += chunk.toString();
        const lines = stdoutBuffer.split('\n');
        stdoutBuffer = lines.pop();

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const data = JSON.parse(trimmed);
            if (data.event === 'step_update') {
              const delta = data.step_update?.text_delta;
              if (delta) {
                timer.markFirstToken();
                fullText += delta;
                chunkIndex += 1;
                if (!request._firstChunkSent) request._firstChunkSent = true;
                if (typeof request.onChunk === 'function') {
                  request.onChunk({ text: delta, index: chunkIndex });
                }
              }
            } else if (data.event === 'result') {
              const res = data.result?.response || fullText;
              if (res) timer.markFirstToken();
              fullText = res;
            }
          } catch (e) {
            if (!line.startsWith('{')) {
              timer.markFirstToken();
              fullText += line;
              chunkIndex += 1;
              if (typeof request.onChunk === 'function') {
                request.onChunk({ text: line, index: chunkIndex });
              }
            }
          }
        }
      });

      child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

      child.on('close', (code) => {
        if (code !== 0 && !fullText) {
          finish(new Error(`Antigravity CLI exited with code ${code}: ${stderr.slice(0, 300)}`));
          return;
        }
        finish(null, fullText.trim());
      });
    });
  }

  addToHistory(role, content) {
    this.conversationHistory.push({ role, content });
    if (this.conversationHistory.length > this.maxHistoryLength) {
      this.conversationHistory = this.conversationHistory.slice(-this.maxHistoryLength);
    }
  }

  clearHistory() { this.conversationHistory = []; }

  getContextString(maxEntries = 6) {
    return this.conversationHistory
      .slice(-maxEntries)
      .map(e => `${e.role}: ${e.content}`)
      .join('\n\n');
  }

  async generateText(prompt, options = {}) {
    if (options?.signal?.aborted) {
      throw new Error('AI request cancelled');
    }

    // If daemon is mid-boot, await its init promise so we reuse it instead of spawning a second cold CLI
    if (!this.daemonReady && this.daemonInitPromise) {
      try {
        await this.daemonInitPromise;
      } catch (_) {}
    }

    // If the warm daemon is ready and idle, execute immediately on the zero-cold-boot daemon
    if (this.daemonReady && !this.activeTurn) {
      try {
        return await this._runDaemonTurn(prompt, options);
      } catch (err) {
        if (err?.message === 'AI request cancelled' || options?.signal?.aborted) {
          throw err;
        }
        console.warn('[Antigravity] Daemon turn failed, falling back:', err.message);
      }
    }

    // If daemon is busy with another turn (e.g. background copilot) or unavailable,
    // execute one-shot CLI fallback
    if (typeof options.onChunk === 'function') {
      return await this._runStreaming(prompt, options);
    }
    return await this._run(prompt, options);
  }

  async generateMultimodal(parts, options = {}) {
    return new Promise((resolve, reject) => {
      this.requestQueue.push({
        type: 'multimodal',
        data: parts,
        resolve,
        reject,
        onChunk: typeof options.onChunk === 'function' ? options.onChunk : null
      });
      this.processQueue();
    });
  }

  async analyzeScreenshots(imageParts, additionalContext = '', options = {}) {
    const contextString = typeof options.contextStringOverride === 'string'
      ? options.contextStringOverride
      : this.getContextString();
    const prompt = buildScreenshotAnalysisPrompt({
      contextString,
      additionalContext,
      programmingLanguage: this.programmingLanguage,
      screenshotCount: imageParts.length,
      oaModeEnabled: options.oaModeEnabled || false
    });
    const result = await this.generateText(prompt, { onChunk: options.onChunk });
    this.addToHistory('assistant', `Screenshot analysis: ${result}`);
    return result;
  }

  async analyzeScreenshot(imageBase64, additionalContext = '', options = {}) {
    return this.analyzeScreenshots(
      [{ inlineData: { mimeType: 'image/png', data: imageBase64 } }],
      additionalContext,
      options
    );
  }

  async askAiWithSessionContext(options = {}) {
    const contextString = typeof options.contextString === 'string' ? options.contextString : this.getContextString();
    const prompt = buildAskAiSessionPrompt({
      contextString,
      transcriptContext: options.transcriptContext || '',
      sessionSummary: options.sessionSummary || '',
      screenshotCount: options.screenshotCount || 0,
      mode: options.mode || 'best-next-answer',
      programmingLanguage: this.programmingLanguage,
      candidateResume: options.candidateResume || '',
      jobDescription: options.jobDescription || '',
      companyInfo: options.companyInfo || '',
      projectDetails: options.projectDetails || '',
      oaModeEnabled: options.oaModeEnabled || false
    });
    const result = await this.generateText(prompt, { onChunk: options.onChunk });
    this.addToHistory('assistant', `Ask AI: ${result}`);
    return result;
  }

  async askAiWithSessionContextAndScreenshots(imageParts, options = {}) {
    const contextString = typeof options.contextString === 'string' ? options.contextString : this.getContextString();
    const prompt = buildAskAiSessionPrompt({
      contextString,
      transcriptContext: options.transcriptContext || '',
      sessionSummary: options.sessionSummary || '',
      screenshotCount: options.screenshotCount || imageParts.length,
      mode: options.mode || 'best-next-answer',
      programmingLanguage: this.programmingLanguage,
      candidateResume: options.candidateResume || '',
      jobDescription: options.jobDescription || '',
      companyInfo: options.companyInfo || '',
      projectDetails: options.projectDetails || '',
      oaModeEnabled: options.oaModeEnabled || false
    });
    const result = await this.generateText(prompt, { onChunk: options.onChunk });
    this.addToHistory('assistant', `Ask AI: ${result}`);
    return result;
  }

  async suggestResponse(context, options = {}) {
    const contextString = typeof options.contextString === 'string' ? options.contextString : this.getContextString();
    const prompt = buildSuggestResponsePrompt({
      contextString,
      context,
      transcriptContext: options.transcriptContext || '',
      candidateResume: options.candidateResume || '',
      jobDescription: options.jobDescription || '',
      companyInfo: options.companyInfo || '',
      projectDetails: options.projectDetails || ''
    });
    return this.generateText(prompt, { onChunk: options.onChunk });
  }

  async generateMeetingNotes(options = {}) {
    const contextString = typeof options.contextString === 'string' ? options.contextString : this.getContextString();
    if (!contextString.trim()) return 'No conversation history to summarize.';
    return this.generateText(buildMeetingNotesPrompt({ contextString }), { onChunk: options.onChunk });
  }

  async generateFollowUpEmail(options = {}) {
    if (this.conversationHistory.length === 0) return 'No conversation history to create email from.';
    return this.generateText(buildFollowUpEmailPrompt({ contextString: this.getContextString() }), { onChunk: options.onChunk });
  }

  async answerQuestion(question, options = {}) {
    const contextString = typeof options.contextString === 'string' && options.contextString.trim()
      ? options.contextString
      : this.getContextString();
    const prompt = buildAnswerQuestionPrompt({
      contextString,
      question,
      programmingLanguage: this.programmingLanguage,
      candidateResume: options.candidateResume || '',
      jobDescription: options.jobDescription || '',
      companyInfo: options.companyInfo || '',
      projectDetails: options.projectDetails || ''
    });
    const result = await this.generateText(prompt, { onChunk: options.onChunk });
    this.addToHistory('user', question);
    this.addToHistory('assistant', result);
    return result;
  }

  async getConversationInsights(options = {}) {
    const contextString = typeof options.contextString === 'string' ? options.contextString : this.getContextString();
    if (!contextString.trim()) return 'Not enough conversation data for insights.';
    return this.generateText(buildInsightsPrompt({ contextString }), { onChunk: options.onChunk });
  }

  dispose() {
    this._killDaemon();
  }
}

// Utility: parse `agy models` output into [{ id, name }]
function parseAntigravityModelsOutput(rawOutput) {
  const text = String(rawOutput || '');
  const models = [];
  const seen = new Set();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^fetching\b/i.test(line) || /^available models/i.test(line) || /^usage:/i.test(line)) {
      continue;
    }

    // Format: "<id>\t<displayName>" or "<id>  <displayName>" or "<id>"
    const tabIdx = line.indexOf('\t');
    let id = '';
    let name = '';
    if (tabIdx !== -1) {
      id = line.slice(0, tabIdx).trim();
      name = line.slice(tabIdx + 1).trim();
    } else {
      const match = line.match(/^([^\s]+)(?:\s{2,}(.+))?$/);
      if (match) {
        id = match[1].trim();
        name = (match[2] || '').trim();
      }
    }

    if (!id || !/^[a-z0-9._:/-]+$/i.test(id) || seen.has(id)) {
      continue;
    }

    seen.add(id);
    models.push({ id, name: name || id });
  }

  return models;
}

// Utility: dynamically query `agy models` and update runtime model cache
async function fetchAntigravityModels() {
  const cmd = resolveAgyCommand();
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      ['models'],
      { shell: false, windowsHide: true, timeout: 15000 },
      (err, stdout, stderr) => {
        if (err) {
          console.warn('[Antigravity] Dynamic model discovery failed:', err.message);
          resolve([]);
          return;
        }
        const parsed = parseAntigravityModelsOutput(`${stdout || ''}\n${stderr || ''}`);
        if (parsed.length > 0) {
          setDiscoveredAntigravityModels(parsed);
        }
        resolve(parsed);
      }
    );
    child.on('error', (err) => {
      console.warn('[Antigravity] Dynamic model discovery spawn error:', err.message);
      resolve([]);
    });
  });
}

// Utility: check if agy CLI is installed
async function isAntigravityInstalled() {
  const cmd = resolveAgyCommand();
  return new Promise((resolve) => {
    const child = execFile(cmd, ['--version'], { shell: process.platform === 'win32', windowsHide: true }, (err) => {
      resolve(!err);
    });
    child.on('error', () => resolve(false));
  });
}

module.exports = AntigravityService;
module.exports.isAntigravityInstalled = isAntigravityInstalled;
module.exports.fetchAntigravityModels = fetchAntigravityModels;
module.exports.parseAntigravityModelsOutput = parseAntigravityModelsOutput;
module.exports.resolveAgyCommand = resolveAgyCommand;
