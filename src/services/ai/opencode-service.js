// ============================================================================
// OPENCODE CLI AI SERVICE - Scorpion AI Assistant
// ============================================================================
// Routes AI requests through the OpenCode CLI (`opencode`).
// Auto-detects available & free OpenCode models via `opencode models`.
// Implements the same public interface as AntigravityService / GeminiService.
// ============================================================================

const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { planSpawn, buildChildEnv } = require('./safe-spawn');

const {
  resolveProgrammingLanguage,
  getDefaultOpenCodeModel,
  resolveOpenCodeModel,
  setDiscoveredOpenCodeModels,
  getOpenCodeModelEntries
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
  resolveOpenCodeCommand,
  isCmdWrapper,
  isOpenCodeInstalled
} = require('./opencode-installer');
const {
  DEFAULT_CLI_TIMEOUT_MS,
  attachTurnControls,
  createTurnTimer
} = require('./cli-latency-logger');

const ISOLATED_OPENCODE_WORKSPACE = path.join(os.tmpdir(), 'app-opencode-workspace');
const ISOLATED_OPENCODE_CONFIG = path.join(os.tmpdir(), 'app-opencode-config');

for (const dir of [ISOLATED_OPENCODE_WORKSPACE, ISOLATED_OPENCODE_CONFIG]) {
  if (!fs.existsSync(dir)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) {}
  }
}

// Parse `opencode models` (plain or `--verbose` JSON blocks) into [{ id, name, provider, isFree }]
function parseOpenCodeModelsOutput(rawOutput) {
  const text = String(rawOutput || '');
  const lines = text.split(/\r?\n/);
  const models = [];
  const seen = new Set();

  let currentId = null;
  let jsonLines = [];
  let braceDepth = 0;
  let inJson = false;

  const commitModel = (id, meta = null) => {
    const normalizedId = String(id || '').trim();
    if (!normalizedId || !normalizedId.includes('/') || seen.has(normalizedId)) {
      return;
    }
    if (meta && meta.status === 'deprecated') {
      return;
    }
    seen.add(normalizedId);

    const slashIdx = normalizedId.indexOf('/');
    const provider = String(meta?.providerID || normalizedId.slice(0, slashIdx)).trim();
    const displayName = String(meta?.name || normalizedId).trim();

    let isFree = false;
    if (meta && meta.cost && typeof meta.cost.input === 'number' && typeof meta.cost.output === 'number') {
      isFree = meta.cost.input === 0 && meta.cost.output === 0;
    } else {
      isFree = provider === 'opencode' || /(?:^|[-/:])free$/i.test(normalizedId);
    }

    models.push({
      id: normalizedId,
      name: displayName,
      provider,
      isFree
    });
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (inJson) {
      jsonLines.push(rawLine);
      for (const ch of rawLine) {
        if (ch === '{') braceDepth += 1;
        else if (ch === '}') braceDepth -= 1;
      }
      if (braceDepth <= 0) {
        let meta = null;
        try {
          meta = JSON.parse(jsonLines.join('\n'));
        } catch (e) {}
        commitModel(currentId, meta);
        currentId = null;
        jsonLines = [];
        braceDepth = 0;
        inJson = false;
      }
      continue;
    }

    if (trimmed.startsWith('{') && currentId) {
      inJson = true;
      jsonLines = [rawLine];
      braceDepth = 0;
      for (const ch of rawLine) {
        if (ch === '{') braceDepth += 1;
        else if (ch === '}') braceDepth -= 1;
      }
      if (braceDepth <= 0) {
        let meta = null;
        try {
          meta = JSON.parse(jsonLines.join('\n'));
        } catch (e) {}
        commitModel(currentId, meta);
        currentId = null;
        jsonLines = [];
        braceDepth = 0;
        inJson = false;
      }
      continue;
    }

    // Plain model ID line: e.g. "opencode/beam-free" or "openrouter/z-ai/glm-5.2:free"
    if (/^[a-z0-9._-]+\/[a-z0-9._:/@-]+$/i.test(trimmed)) {
      if (currentId) {
        commitModel(currentId, null);
      }
      currentId = trimmed;
    }
  }

  if (currentId) {
    commitModel(currentId, null);
  }

  return models;
}

function runOpenCodeModelsCommand(args, useIsolatedConfig = false) {
  const cmd = resolveOpenCodeCommand();
  const env = useIsolatedConfig
    ? { ...process.env, XDG_CONFIG_HOME: ISOLATED_OPENCODE_CONFIG }
    : process.env;

  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      {
        shell: isCmdWrapper(cmd),
        windowsHide: true,
        timeout: 20000,
        maxBuffer: 10 * 1024 * 1024,
        env
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, output: `${stdout || ''}\n${stderr || ''}`, error: err.message });
          return;
        }
        resolve({ ok: true, output: stdout || '' });
      }
    );
    child.on('error', (err) => resolve({ ok: false, output: '', error: err.message }));
  });
}

let cachedOpenCodeModelsResult = null;
let cachedOpenCodeModelsAt = 0;
let pendingOpenCodeModelsPromise = null;
const OPENCODE_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

async function fetchOpenCodeModels({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedOpenCodeModelsResult && now - cachedOpenCodeModelsAt < OPENCODE_MODELS_CACHE_TTL_MS) {
    return cachedOpenCodeModelsResult;
  }
  if (pendingOpenCodeModelsPromise) {
    return pendingOpenCodeModelsPromise;
  }

  // Try plain `models` first for v2.x (avoids failing `--verbose` roundtrip), then v1.x/isolated fallbacks
  const attempts = [
    { args: ['models'], isolated: false },
    { args: ['models', '--verbose', '--pure'], isolated: false },
    { args: ['models'], isolated: true },
    { args: ['models', '--verbose', '--pure'], isolated: true },
    { args: ['models', 'opencode', '--verbose', '--pure'], isolated: true },
    { args: ['models', '--pure'], isolated: true }
  ];

  pendingOpenCodeModelsPromise = (async () => {
    for (const attempt of attempts) {
      const res = await runOpenCodeModelsCommand(attempt.args, attempt.isolated);
      if (res.ok) {
        const parsed = parseOpenCodeModelsOutput(res.output);
        if (parsed.length > 0) {
          setDiscoveredOpenCodeModels(parsed);
          const sortedEntries = getOpenCodeModelEntries();
          const freeModels = sortedEntries.filter((m) => m.isFree);
          cachedOpenCodeModelsResult = { models: sortedEntries, freeModels };
          cachedOpenCodeModelsAt = Date.now();
          return cachedOpenCodeModelsResult;
        }
      }
    }
    return { models: [], freeModels: [] };
  })();

  try {
    return await pendingOpenCodeModelsPromise;
  } finally {
    pendingOpenCodeModelsPromise = null;
  }
}

function extractTextFromOpenCodeJsonEvent(data) {
  if (!data || typeof data !== 'object') return '';

  // opencode `run --format json` emits NDJSON events such as:
  // { type: "text", part: { text: "..." } }
  // { type: "message.part.updated", properties: { part: { type: "text", text: "..." }, delta: "..." } }
  if (typeof data.delta === 'string') return data.delta;
  if (typeof data.properties?.delta === 'string') return data.properties.delta;
  if (data.type === 'text' && typeof data.part?.text === 'string') return data.part.text;
  if (typeof data.text === 'string') return data.text;
  if (typeof data.content === 'string') return data.content;

  if (data.properties?.part?.type === 'text' && typeof data.properties.part.text === 'string') {
    return data.properties.part.text;
  }

  return '';
}

class OpenCodeService {
  constructor(options = {}) {
    this.programmingLanguage = resolveProgrammingLanguage(options.programmingLanguage);
    this.modelName = resolveOpenCodeModel(options.modelName || getDefaultOpenCodeModel());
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
    this.opencodeCmd = resolveOpenCodeCommand();
    this.timeoutMs = options.timeoutMs;
    this.activeControllers = new Set();
    this._inFlightTail = Promise.resolve();

    console.log(`OpenCodeService initialized using binary: ${this.opencodeCmd} (model: ${this.modelName || 'default'})`);
  }

  updateConfiguration(options = {}) {
    const previousLang = this.programmingLanguage;
    const nextLang = resolveProgrammingLanguage(options.programmingLanguage ?? this.programmingLanguage);
    const langChanged = nextLang !== previousLang;
    this.programmingLanguage = nextLang;

    const previousModel = this.modelName;
    const nextModel = resolveOpenCodeModel(options.modelName ?? this.modelName);
    const modelChanged = nextModel !== previousModel;
    this.modelName = nextModel;
    this.opencodeCmd = resolveOpenCodeCommand();

    return { apiKeyChanged: false, modelChanged, programmingLanguageChanged: langChanged };
  }

  isQuotaExhaustedError() { return false; }
  isAuthenticationError() { return false; }

  isRetryableError(error) {
    const msg = String(error?.message || '');
    return msg.includes('ENOENT') || msg.includes('spawn') || msg.includes('ECONNRESET');
  }

  _buildRunArgs(prompt) {
    const args = ['run', '--format', 'json', '--auto'];
    const effectiveModel = (this.modelName && this.modelName !== 'opencode')
      ? this.modelName
      : getDefaultOpenCodeModel();
    if (effectiveModel && effectiveModel !== 'opencode') {
      args.push('-m', effectiveModel);
    }

    const safePrompt = typeof prompt === 'string' && prompt.length > 20000
      ? prompt.slice(prompt.length - 20000)
      : prompt;

    args.push(safePrompt);
    return args;
  }

  cancelActiveRequest() {
    for (const controller of [...this.activeControllers]) {
      try {
        controller.abort();
      } catch (_) {}
    }
    this.activeControllers.clear();
  }

  _enqueueExecution(task) {
    const run = this._inFlightTail.then(() => task(), () => task());
    this._inFlightTail = run.catch(() => {});
    return run;
  }

  _spawnRun(prompt, { onChunk = null, useIsolatedConfig = false, timeoutMs, signal } = {}) {
    return new Promise((resolve, reject) => {
      const timer = createTurnTimer({ provider: 'opencode', mode: 'oneshot', model: this.modelName });
      const controller = new AbortController();
      this.activeControllers.add(controller);
      this.opencodeCmd = resolveOpenCodeCommand();
      const args = this._buildRunArgs(prompt);
      const env = useIsolatedConfig
        ? buildChildEnv({ XDG_CONFIG_HOME: ISOLATED_OPENCODE_CONFIG })
        : buildChildEnv();

      let fullText = '';
      let chunkIndex = 0;
      let stderr = '';
      let stdoutBuffer = '';
      let settled = false;
      let controls = { cleanup: () => {} };

      // Prompt is the last arg; planSpawn moves it to stdin when a shell is required.
      const plan = planSpawn(this.opencodeCmd, args.slice(0, -1), args[args.length - 1]);
      const child = spawn(plan.command, plan.args, {
        stdio: [plan.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        cwd: ISOLATED_OPENCODE_WORKSPACE,
        shell: plan.shell,
        windowsHide: true,
        env
      });
      if (plan.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.end(plan.stdin);
      }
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

      const combinedSignal = signal
        ? AbortSignal.any([controller.signal, signal])
        : controller.signal;

      controls = attachTurnControls({
        timeoutMs: timeoutMs ?? this.timeoutMs,
        fallbackTimeoutMs: DEFAULT_CLI_TIMEOUT_MS,
        signal: combinedSignal,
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
          finish(new Error('OpenCode CLI (opencode) not found. Ensure opencode is installed and in PATH.'));
        } else {
          finish(err);
        }
      });

      const processLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const data = JSON.parse(trimmed);
          const textPiece = extractTextFromOpenCodeJsonEvent(data);
          if (textPiece) {
            // If event sends cumulative text, compute delta; otherwise append
            let delta = textPiece;
            if (fullText && textPiece.startsWith(fullText)) {
              delta = textPiece.slice(fullText.length);
            }
            if (delta) {
              timer.markFirstToken();
              fullText += delta;
              chunkIndex += 1;
              if (typeof onChunk === 'function') {
                onChunk({ text: delta, index: chunkIndex });
              }
            }
          }
        } catch (e) {
          if (!trimmed.startsWith('{')) {
            timer.markFirstToken();
            fullText += (fullText ? '\n' : '') + trimmed;
            chunkIndex += 1;
            if (typeof onChunk === 'function') {
              onChunk({ text: trimmed, index: chunkIndex });
            }
          }
        }
      };

      child.stdout.on('data', (chunk) => {
        timer.markFirstByte();
        stdoutBuffer += chunk.toString();
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop();
        for (const line of lines) {
          processLine(line);
        }
      });

      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });

      child.on('close', (code) => {
        if (stdoutBuffer.trim()) {
          processLine(stdoutBuffer);
        }
        if (code !== 0 && !fullText.trim()) {
          const err = new Error(`OpenCode CLI exited with code ${code}: ${stderr.slice(0, 300)}`);
          err.stderr = stderr;
          finish(err);
          return;
        }
        finish(null, fullText.trim());
      });
    });
  }

  async generateText(prompt, options = {}) {
    if (options?.signal?.aborted) {
      throw new Error('AI request cancelled');
    }
    const onChunk = typeof options.onChunk === 'function' ? options.onChunk : null;
    return this._enqueueExecution(async () => {
      if (options?.signal?.aborted) {
        throw new Error('AI request cancelled');
      }
      try {
        return await this._spawnRun(prompt, {
          onChunk,
          useIsolatedConfig: false,
          timeoutMs: options.timeoutMs,
          signal: options.signal
        });
      } catch (error) {
        const msg = String(error?.message || '') + ' ' + String(error?.stderr || '');
        if (msg.includes('Configuration is invalid') || msg.includes('opencode.json')) {
          return await this._spawnRun(prompt, {
            onChunk,
            useIsolatedConfig: true,
            timeoutMs: options.timeoutMs,
            signal: options.signal
          });
        }
        throw error;
      }
    });
  }

  _extractText(data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data)) {
      return data
        .filter((p) => typeof p === 'string' || p?.text)
        .map((p) => (typeof p === 'string' ? p : p.text))
        .join('\n');
    }
    return String(data || '');
  }

  async generateMultimodal(parts, options = {}) {
    const prompt = this._extractText(parts);
    return this.generateText(prompt, options);
  }

  addToHistory(role, content) {
    this.conversationHistory.push({ role, content });
    if (this.conversationHistory.length > this.maxHistoryLength) {
      this.conversationHistory = this.conversationHistory.slice(-this.maxHistoryLength);
    }
  }

  clearHistory() {
    this.conversationHistory = [];
  }

  getContextString(maxEntries = 6) {
    return this.conversationHistory
      .slice(-maxEntries)
      .map((e) => `${e.role}: ${e.content}`)
      .join('\n\n');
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

  dispose() {}
}

module.exports = OpenCodeService;
module.exports.isOpenCodeInstalled = isOpenCodeInstalled;
module.exports.fetchOpenCodeModels = fetchOpenCodeModels;
module.exports.parseOpenCodeModelsOutput = parseOpenCodeModelsOutput;
module.exports.extractTextFromOpenCodeJsonEvent = extractTextFromOpenCodeJsonEvent;
