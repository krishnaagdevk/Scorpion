// ============================================================================
// CLI AGENT SERVICE - Open-Cluely AI Assistant
// ============================================================================
// Generic wrapper for coding agent CLIs: codex, claude (Claude Code), etc.
// Implements the same public interface as GeminiService / OllamaService.
// ============================================================================

const { spawn, execFile } = require('child_process');
const { resolveProgrammingLanguage } = require('../../config');
const { planSpawn, ensureAgentWorkspace, buildChildEnv } = require('./safe-spawn');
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
  attachTurnControls,
  createTurnTimer
} = require('./cli-latency-logger');

// Map of supported CLI agent commands
const CLI_AGENTS = {
  codex: { cmd: 'codex', args: ['--non-interactive'], name: 'OpenAI Codex' },
  'claude-code': { cmd: 'claude', args: ['--print'], name: 'Claude Code' },
  custom: { cmd: null, args: [], name: 'Custom CLI Agent' }
};

class CliAgentService {
  constructor(options = {}) {
    this.agentType = options.agentType || 'codex';
    this.customCmd = options.customCmd || '';
    this.customArgs = Array.isArray(options.customArgs) ? options.customArgs : [];
    this.programmingLanguage = resolveProgrammingLanguage(options.programmingLanguage);

    this.conversationHistory = [];
    this.maxHistoryLength = 20;
    this.requestQueue = [];
    this.isProcessing = false;
    this.lastRequestTime = 0;
    this.minRequestInterval = 500;
    this.maxRetries = 2;
    this.timeoutMs = options.timeoutMs;
    this.activeControllers = new Set();

    // Interface compat
    this.dailyTokenCount = 0;
    this.maxDailyTokens = Infinity;
    this.lastResetTime = Date.now();
    this.apiKey = '';
    this.modelName = this.agentType;

    const agentConfig = CLI_AGENTS[this.agentType] || CLI_AGENTS.custom;
    this.cliCmd = this.agentType === 'custom' ? this.customCmd : agentConfig.cmd;
    this.cliArgs = this.agentType === 'custom' ? this.customArgs : agentConfig.args;
    this.agentName = agentConfig.name;

    console.log(`CliAgentService initialized: ${this.agentName} (${this.cliCmd})`);
  }

  updateConfiguration(options = {}) {
    const prevLang = this.programmingLanguage;
    if (options.agentType && options.agentType !== this.agentType) {
      this.agentType = options.agentType;
      const cfg = CLI_AGENTS[this.agentType] || CLI_AGENTS.custom;
      this.cliCmd = this.agentType === 'custom' ? (options.customCmd || this.customCmd) : cfg.cmd;
      this.cliArgs = this.agentType === 'custom' ? (options.customArgs || this.customArgs) : cfg.args;
      this.agentName = cfg.name;
      this.modelName = this.agentType;
    }
    if (options.customCmd) this.customCmd = options.customCmd;
    this.programmingLanguage = resolveProgrammingLanguage(options.programmingLanguage ?? this.programmingLanguage);
    return { apiKeyChanged: false, modelChanged: false, programmingLanguageChanged: this.programmingLanguage !== prevLang };
  }

  isQuotaExhaustedError() { return false; }
  isAuthenticationError() { return false; }

  isRetryableError(error) {
    const msg = String(error?.message || '');
    return msg.includes('ENOENT') || msg.includes('spawn') || msg.includes('timeout');
  }

  async waitForRateLimit() {
    const elapsed = Date.now() - this.lastRequestTime;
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
        req.resolve(await this._executeRequest(req));
      } catch (err) {
        req.reject(err);
      }
    }
    this.isProcessing = false;
  }

  async _executeRequest(request, retryCount = 0) {
    try {
      const prompt = typeof request.data === 'string'
        ? request.data
        : this._extractText(request.data);

      if (typeof request.onChunk === 'function') {
        return await this._runStreaming(prompt, request);
      }
      return await this._run(prompt);
    } catch (error) {
      console.error(`[CliAgent:${this.agentType}] Error (attempt ${retryCount + 1}):`, error.message);
      if (request._firstChunkSent) throw error;
      if (retryCount < this.maxRetries && this.isRetryableError(error)) {
        await new Promise(r => setTimeout(r, Math.pow(2, retryCount) * 500));
        return this._executeRequest(request, retryCount + 1);
      }
      throw error;
    }
  }

  _extractText(data) {
    if (typeof data === 'string') return data;
    if (Array.isArray(data)) {
      return data.filter(p => typeof p === 'string' || p?.text).map(p => typeof p === 'string' ? p : p.text).join('\n');
    }
    return String(data || '');
  }

  _buildSpawnArgs(prompt) {
    if (!this.cliCmd) throw new Error('No CLI command configured for custom agent.');
    // For codex: codex --non-interactive "prompt"
    // For claude-code: claude --print "prompt"
    return [...this.cliArgs, prompt];
  }

  _planSpawn(prompt) {
    if (!this.cliCmd) throw new Error('No CLI command configured for custom agent.');
    return planSpawn(this.cliCmd, this.cliArgs, prompt);
  }

  // Untrusted prompt text never goes through a shell; agents run in an empty
  // scratch directory so injected instructions cannot touch project files.
  _launch(plan) {
    const child = spawn(plan.command, plan.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: plan.shell,
      windowsHide: true,
      cwd: ensureAgentWorkspace(),
      env: buildChildEnv()
    });
    child.stdin.on('error', () => {});
    child.stdin.end(plan.stdin || undefined);
    return child;
  }

  cancelActiveRequest() {
    for (const controller of [...this.activeControllers]) {
      try {
        controller.abort();
      } catch (_) {}
    }
    this.activeControllers.clear();
  }

  async _run(prompt, options = {}) {
    return new Promise((resolve, reject) => {
      if (!this.cliCmd) {
        return reject(new Error('No CLI command configured. Set a custom command in settings.'));
      }

      const timer = createTurnTimer({ provider: this.agentType, mode: 'oneshot', model: this.cliCmd });
      const controller = new AbortController();
      this.activeControllers.add(controller);
      let stdout = '';
      let stderr = '';
      let settled = false;
      let controls = { cleanup: () => {} };
      let plan;
      try {
        plan = this._planSpawn(prompt);
      } catch (err) {
        this.activeControllers.delete(controller);
        return reject(err);
      }

      console.log(`[CliAgent] Running: ${this.cliCmd} ${this.cliArgs.join(' ')} "<prompt>"`);

      const child = this._launch(plan);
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
          finish(new Error(`CLI agent "${this.cliCmd}" not found on PATH. Install ${this.agentName} and ensure it is in PATH.`));
        } else {
          finish(err);
        }
      });

      child.stdout.on('data', (c) => {
        timer.markFirstToken();
        stdout += c.toString();
      });
      child.stderr.on('data', c => { stderr += c.toString(); });

      child.on('close', (code) => {
        if (code !== 0 && !stdout.trim()) {
          finish(new Error(`${this.agentName} CLI exited with code ${code}: ${stderr.slice(0, 300)}`));
          return;
        }
        finish(null, stdout.trim());
      });
    });
  }

  async _runStreaming(prompt, request) {
    return new Promise((resolve, reject) => {
      if (!this.cliCmd) {
        return reject(new Error('No CLI command configured.'));
      }

      const timer = createTurnTimer({ provider: this.agentType, mode: 'oneshot-stream', model: this.cliCmd });
      const controller = new AbortController();
      this.activeControllers.add(controller);
      let fullText = '';
      let chunkIndex = 0;
      let stderr = '';
      let settled = false;
      let controls = { cleanup: () => {} };
      let plan;
      try {
        plan = this._planSpawn(prompt);
      } catch (err) {
        this.activeControllers.delete(controller);
        return reject(err);
      }

      const child = this._launch(plan);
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
          finish(new Error(`CLI agent "${this.cliCmd}" not found on PATH.`));
        } else {
          finish(err);
        }
      });

      child.stdout.on('data', (chunk) => {
        const text = chunk.toString();
        if (text) {
          timer.markFirstToken();
          fullText += text;
          chunkIndex++;
          if (!request._firstChunkSent) request._firstChunkSent = true;
          request.onChunk({ text, index: chunkIndex });
        }
      });

      child.stderr.on('data', c => { stderr += c.toString(); });

      child.on('close', (code) => {
        if (code !== 0 && !fullText) {
          finish(new Error(`${this.agentName} CLI exited with code ${code}: ${stderr.slice(0, 300)}`));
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

  getContextString() {
    return this.conversationHistory.map(e => `${e.role}: ${e.content}`).join('\n\n');
  }

  async generateText(prompt, options = {}) {
    return new Promise((resolve, reject) => {
      this.requestQueue.push({ type: 'text', data: prompt, resolve, reject, onChunk: typeof options.onChunk === 'function' ? options.onChunk : null });
      this.processQueue();
    });
  }

  async generateMultimodal(parts, options = {}) {
    return new Promise((resolve, reject) => {
      this.requestQueue.push({ type: 'multimodal', data: parts, resolve, reject, onChunk: typeof options.onChunk === 'function' ? options.onChunk : null });
      this.processQueue();
    });
  }

  async analyzeScreenshots(imageParts, additionalContext = '', options = {}) {
    const contextString = typeof options.contextStringOverride === 'string' ? options.contextStringOverride : this.getContextString();
    const prompt = buildScreenshotAnalysisPrompt({ contextString, additionalContext, programmingLanguage: this.programmingLanguage, screenshotCount: imageParts.length });
    const result = await this.generateText(`${prompt}\n\n[Note: ${imageParts.length} screenshot(s) captured. CLI mode — no image data forwarded.]`, { onChunk: options.onChunk });
    this.addToHistory('assistant', `Screenshot analysis: ${result}`);
    return result;
  }

  async analyzeScreenshot(imageBase64, additionalContext = '') {
    return this.analyzeScreenshots([{ inlineData: { mimeType: 'image/png', data: imageBase64 } }], additionalContext);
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
    const result = await this.generateText(`${prompt}\n\n[Note: ${imageParts.length} screenshot(s) not forwarded to CLI.]`, { onChunk: options.onChunk });
    this.addToHistory('assistant', `Ask AI: ${result}`);
    return result;
  }

  async suggestResponse(context, options = {}) {
    const contextString = typeof options.contextString === 'string' ? options.contextString : this.getContextString();
    return this.generateText(buildSuggestResponsePrompt({
      contextString,
      context,
      transcriptContext: options.transcriptContext || '',
      candidateResume: options.candidateResume || '',
      jobDescription: options.jobDescription || '',
      companyInfo: options.companyInfo || '',
      projectDetails: options.projectDetails || ''
    }), { onChunk: options.onChunk });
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
}

// Check if a CLI agent is available on PATH
async function isCliAgentInstalled(agentType) {
  const cfg = CLI_AGENTS[agentType];
  if (!cfg || !cfg.cmd) return false;
  return new Promise((resolve) => {
    const child = execFile(cfg.cmd, ['--version'], { shell: process.platform === 'win32', windowsHide: true }, (err) => {
      resolve(!err);
    });
    child.on('error', () => resolve(false));
  });
}

module.exports = CliAgentService;
module.exports.isCliAgentInstalled = isCliAgentInstalled;
module.exports.CLI_AGENTS = CLI_AGENTS;
