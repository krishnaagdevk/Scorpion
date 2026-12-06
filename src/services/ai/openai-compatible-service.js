// ============================================================================
// OPENAI-COMPATIBLE AI SERVICE - Scorpion AI Assistant
// ============================================================================
// Supports any OpenAI-compatible Chat Completions endpoint (Groq, OpenRouter,
// Together, DeepSeek, Mistral, OpenAI, LM Studio, vLLM, etc.) with streaming
// and multimodal image support.
// ============================================================================

const {
  resolveProgrammingLanguage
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

const DEFAULT_OPENAI_COMPAT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_OPENAI_COMPAT_MODEL = 'gpt-4o-mini';

function buildChatCompletionsUrl(baseUrl) {
  const cleaned = String(baseUrl || DEFAULT_OPENAI_COMPAT_BASE_URL).trim().replace(/\/+$/, '');
  if (!cleaned) {
    return `${DEFAULT_OPENAI_COMPAT_BASE_URL}/chat/completions`;
  }
  if (/\/chat\/completions$/i.test(cleaned)) {
    return cleaned;
  }
  return `${cleaned}/chat/completions`;
}

class OpenAiCompatibleService {
  constructor(options = {}) {
    this.apiKey = String(options.apiKey || '').trim();
    this.baseUrl = String(options.baseUrl || DEFAULT_OPENAI_COMPAT_BASE_URL).trim().replace(/\/+$/, '');
    this.modelName = String(options.modelName || DEFAULT_OPENAI_COMPAT_MODEL).trim();
    this.programmingLanguage = resolveProgrammingLanguage(options.programmingLanguage);
    this.fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : fetch;

    this.requestQueue = [];
    this.lastRequestTime = 0;
    this.minRequestInterval = 0;
    this.maxRetries = 2;
    // A hung endpoint would otherwise block the serial request queue forever.
    this.requestTimeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 120000;
    this.isProcessing = false;

    this.conversationHistory = [];
    this.maxHistoryLength = 20;

    this.dailyTokenCount = 0;
    this.maxDailyTokens = Infinity;
    this.lastResetTime = Date.now();

    console.log('OpenAiCompatibleService initialized:', this.modelName, 'at', this.baseUrl);
  }

  updateConfiguration(options = {}) {
    const previousProgrammingLanguage = this.programmingLanguage;
    const nextApiKey = String(options.apiKey ?? this.apiKey ?? '').trim();
    const nextBaseUrl = String(options.baseUrl ?? this.baseUrl ?? DEFAULT_OPENAI_COMPAT_BASE_URL).trim().replace(/\/+$/, '');
    const nextModelName = String(options.modelName ?? this.modelName ?? DEFAULT_OPENAI_COMPAT_MODEL).trim();
    const nextProgrammingLanguage = resolveProgrammingLanguage(
      options.programmingLanguage ?? this.programmingLanguage
    );

    const apiKeyChanged = nextApiKey !== this.apiKey || nextBaseUrl !== this.baseUrl;
    const modelChanged = nextModelName !== this.modelName;
    const programmingLanguageChanged = nextProgrammingLanguage !== previousProgrammingLanguage;

    this.apiKey = nextApiKey;
    this.baseUrl = nextBaseUrl || DEFAULT_OPENAI_COMPAT_BASE_URL;
    this.modelName = nextModelName || DEFAULT_OPENAI_COMPAT_MODEL;
    this.programmingLanguage = nextProgrammingLanguage;

    return {
      apiKeyChanged,
      modelChanged,
      programmingLanguageChanged
    };
  }

  isQuotaExhaustedError(error) {
    const msg = String(error?.message || '').toLowerCase();
    return msg.includes('429') || msg.includes('quota') || msg.includes('rate limit') || msg.includes('insufficient_quota');
  }

  isAuthenticationError(error) {
    const msg = String(error?.message || '').toLowerCase();
    return msg.includes('401') || msg.includes('403') || msg.includes('invalid_api_key') || msg.includes('unauthorized');
  }

  isRetryableError(error) {
    const msg = String(error?.message || '');
    return (
      msg.includes('ECONNREFUSED') ||
      msg.includes('ECONNRESET') ||
      msg.includes('fetch failed') ||
      msg.includes('500') ||
      msg.includes('502') ||
      msg.includes('503')
    );
  }

  async waitForRateLimit() {
    const now = Date.now();
    const elapsed = now - this.lastRequestTime;
    if (elapsed < this.minRequestInterval) {
      await new Promise((resolve) => setTimeout(resolve, this.minRequestInterval - elapsed));
    }
    this.lastRequestTime = Date.now();
  }

  async processQueue() {
    if (this.isProcessing || this.requestQueue.length === 0) {
      return;
    }

    this.isProcessing = true;
    while (this.requestQueue.length > 0) {
      const request = this.requestQueue.shift();
      try {
        await this.waitForRateLimit();
        const result = await this._executeRequest(request);
        request.resolve(result);
      } catch (error) {
        request.reject(error);
      }
    }
    this.isProcessing = false;
  }

  _buildHeaders() {
    const headers = {
      'Content-Type': 'application/json'
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  _buildMessages(data) {
    if (typeof data === 'string') {
      return [
        { role: 'system', content: 'You are a helpful AI assistant.' },
        { role: 'user', content: data }
      ];
    }

    if (Array.isArray(data)) {
      const contentParts = [];
      for (const part of data) {
        if (typeof part === 'string' && part.trim()) {
          contentParts.push({ type: 'text', text: part });
        } else if (part?.text) {
          contentParts.push({ type: 'text', text: String(part.text) });
        } else if (part?.inlineData?.data) {
          const mimeType = part.inlineData.mimeType || 'image/jpeg';
          contentParts.push({
            type: 'image_url',
            image_url: {
              url: `data:${mimeType};base64,${part.inlineData.data}`
            }
          });
        }
      }

      if (contentParts.length === 0) {
        contentParts.push({ type: 'text', text: '' });
      }

      return [
        { role: 'system', content: 'You are a helpful AI assistant.' },
        { role: 'user', content: contentParts }
      ];
    }

    return [
      { role: 'system', content: 'You are a helpful AI assistant.' },
      { role: 'user', content: String(data || '') }
    ];
  }

  async _executeRequest(request, retryCount = 0) {
    try {
      if (typeof request.onChunk === 'function') {
        return await this._streamChat(request.data, request);
      }
      return await this._chat(request.data);
    } catch (error) {
      console.error(`OpenAI-Compatible request error (attempt ${retryCount + 1}):`, error.message);

      if (request._firstChunkSent || this.isAuthenticationError(error) || this.isQuotaExhaustedError(error)) {
        throw error;
      }

      if (retryCount < this.maxRetries && this.isRetryableError(error)) {
        const backoffTime = Math.pow(2, retryCount) * 1000;
        await new Promise((resolve) => setTimeout(resolve, backoffTime));
        return this._executeRequest(request, retryCount + 1);
      }

      throw error;
    }
  }

  async _chat(data) {
    const url = buildChatCompletionsUrl(this.baseUrl);
    const messages = this._buildMessages(data);

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: this._buildHeaders(),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
      body: JSON.stringify({
        model: this.modelName,
        messages,
        stream: false
      })
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`OpenAI-Compatible API error ${response.status}: ${errorText}`);
    }

    const result = await response.json();
    const text = result?.choices?.[0]?.message?.content || '';
    return typeof text === 'string' ? text : String(text || '');
  }

  async _streamChat(data, request) {
    const url = buildChatCompletionsUrl(this.baseUrl);
    const messages = this._buildMessages(data);

    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: this._buildHeaders(),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
      body: JSON.stringify({
        model: this.modelName,
        messages,
        stream: true
      })
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`OpenAI-Compatible API error ${response.status}: ${errorText}`);
    }

    if (!response.body) {
      const result = await response.json();
      const text = result?.choices?.[0]?.message?.content || '';
      if (text) {
        request._firstChunkSent = true;
        request.onChunk({ text, index: 1 });
      }
      return text;
    }

    let fullText = '';
    let chunkIndex = 0;
    const decoder = new TextDecoder();
    let buffer = '';

    for await (const rawChunk of response.body) {
      buffer += typeof rawChunk === 'string' ? rawChunk : decoder.decode(rawChunk, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;

        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') {
          return fullText;
        }

        try {
          const parsed = JSON.parse(payload);
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta.length > 0) {
            fullText += delta;
            chunkIndex += 1;
            if (!request._firstChunkSent) {
              request._firstChunkSent = true;
            }
            request.onChunk({ text: delta, index: chunkIndex });
          }
        } catch (_) {
          // Ignore malformed/partial SSE event lines
        }
      }
    }

    return fullText;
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
      .map((entry) => `${entry.role}: ${entry.content}`)
      .join('\n\n');
  }

  async generateText(prompt, options = {}) {
    return new Promise((resolve, reject) => {
      const request = {
        type: 'text',
        data: prompt,
        resolve,
        reject,
        onChunk: typeof options.onChunk === 'function' ? options.onChunk : null
      };
      this.requestQueue.push(request);
      this.processQueue();
    });
  }

  async generateMultimodal(parts, options = {}) {
    return new Promise((resolve, reject) => {
      const request = {
        type: 'multimodal',
        data: parts,
        resolve,
        reject,
        onChunk: typeof options.onChunk === 'function' ? options.onChunk : null
      };
      this.requestQueue.push(request);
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

    const result = await this.generateMultimodal([{ text: prompt }, ...imageParts], {
      onChunk: options.onChunk
    });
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
    const contextString = typeof options.contextString === 'string'
      ? options.contextString
      : this.getContextString();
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
    const contextString = typeof options.contextString === 'string'
      ? options.contextString
      : this.getContextString();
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

    const result = await this.generateMultimodal([{ text: prompt }, ...imageParts], {
      onChunk: options.onChunk
    });
    this.addToHistory('assistant', `Ask AI: ${result}`);
    return result;
  }

  async suggestResponse(context, options = {}) {
    const contextString = typeof options.contextString === 'string'
      ? options.contextString
      : this.getContextString();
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
    const contextString = typeof options.contextString === 'string'
      ? options.contextString
      : this.getContextString();
    if (!contextString.trim()) {
      return 'No conversation history to summarize.';
    }
    return this.generateText(buildMeetingNotesPrompt({ contextString }), { onChunk: options.onChunk });
  }

  async generateFollowUpEmail(options = {}) {
    if (this.conversationHistory.length === 0) {
      return 'No conversation history to create email from.';
    }
    return this.generateText(buildFollowUpEmailPrompt({ contextString: this.getContextString() }), {
      onChunk: options.onChunk
    });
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
    const contextString = typeof options.contextString === 'string'
      ? options.contextString
      : this.getContextString();
    if (!contextString.trim()) {
      return 'Not enough conversation data for insights.';
    }
    return this.generateText(buildInsightsPrompt({ contextString }), { onChunk: options.onChunk });
  }
}

module.exports = OpenAiCompatibleService;
module.exports.buildChatCompletionsUrl = buildChatCompletionsUrl;
module.exports.DEFAULT_OPENAI_COMPAT_BASE_URL = DEFAULT_OPENAI_COMPAT_BASE_URL;
module.exports.DEFAULT_OPENAI_COMPAT_MODEL = DEFAULT_OPENAI_COMPAT_MODEL;
