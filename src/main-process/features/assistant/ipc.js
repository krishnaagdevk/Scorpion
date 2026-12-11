const { createStreamForwarder } = require('../../shared/stream-forwarder');
const { buildCodeTranslatePrompt } = require('../../../services/ai/prompts');
function registerAssistantIpc({
  ipcMain,
  screenshotManager,
  ocrService,
  windowController,
  geminiRuntime,
  assemblyAiService,
  sendToRenderer,
  quitApplication,
  getAppState,
  qaManager
}) {
  let chatContext = [];

  function getAllKeysUnavailableMessage() {
    return 'All configured Gemini API keys are currently unavailable (quota exhausted or invalid). Please wait and try again later.';
  }

  function appendModelAttribution(text, meta, service, onChunk) {
    if (!text) return text;
    const provider = meta?.provider || geminiRuntime.getActiveAiProvider?.() || '';
    const model = meta?.modelName || service?.modelName || '';
    const label = [provider, model].filter(Boolean).join(' / ');
    if (!label) return text;
    const footer = `\n\n---\n*Model: ${label}*`;
    if (typeof onChunk === 'function') {
      onChunk({ text: footer, index: 999999 });
    }
    return `${text}${footer}`;
  }

  function mapGeminiErrorMessage(error, fallbackPrefix = 'Request failed') {
    const message = String(error?.message || '');
    const normalizedMessage = message.toLowerCase();

    if (geminiRuntime.isAllKeysUnavailableError?.(error)) {
      return getAllKeysUnavailableMessage();
    }

    if (normalizedMessage.includes('antigravity cli') || normalizedMessage.includes('agy')) {
      return 'Antigravity CLI (agy) not found or failed. Ensure agy is installed and in PATH.';
    }

    if (normalizedMessage.includes('opencode')) {
      return 'OpenCode CLI (opencode) not found or failed. Ensure opencode is installed or re-sync in Settings.';
    }

    if (normalizedMessage.includes('cli agent') || normalizedMessage.includes('not found on path')) {
      return 'CLI agent not found. Ensure the CLI is installed and in PATH.';
    }

    if (normalizedMessage.includes('ollama service not available') || normalizedMessage.includes('econnrefused')) {
      return 'Cannot connect to Ollama. Make sure Ollama is running locally.';
    }

    if (normalizedMessage.includes('no api key configured') || normalizedMessage.includes('no gemini api key')) {
      return 'No Gemini API key configured. Add it in Settings.';
    }

    if (
      normalizedMessage.includes('api key not valid') ||
      normalizedMessage.includes('invalid api key') ||
      normalizedMessage.includes('api_key_invalid') ||
      normalizedMessage.includes('permission denied') ||
      normalizedMessage.includes('permission_denied') ||
      normalizedMessage.includes('unauthorized') ||
      normalizedMessage.includes('forbidden') ||
      normalizedMessage.includes('401') ||
      normalizedMessage.includes('403')
    ) {
      return 'Invalid Gemini API key. Please check the key values in Settings.';
    }

    if (
      normalizedMessage.includes('quota') ||
      normalizedMessage.includes('daily request limit') ||
      normalizedMessage.includes('exceeded your current quota')
    ) {
      return 'API quota exceeded. Please try again later.';
    }

    if (normalizedMessage.includes('network') || normalizedMessage.includes('fetch')) {
      return 'Network error. Please check your internet connection.';
    }

    if (normalizedMessage.includes('model')) {
      return 'AI model error. Please try a different model.';
    }

    return message ? `${fallbackPrefix}: ${message}` : fallbackPrefix;
  }

  async function analyzeForMeetingWithContext(contextInput = '') {
    const payload = typeof contextInput === 'object' && contextInput !== null
      ? contextInput
      : { contextString: String(contextInput || '') };

    const contextString = typeof payload.contextString === 'string' ? payload.contextString : '';
    const enabledScreenshotIds = Array.isArray(payload.enabledScreenshotIds) ? payload.enabledScreenshotIds : null;

    console.log('Starting context-aware analysis...');
    console.log('Context length:', contextString.length);
    console.log('API Keys configured:', geminiRuntime.getApiKeys().length);
    console.log('Model initialized:', !!(geminiRuntime.getService() && geminiRuntime.getService().model));
    console.log('Programming language preference:', geminiRuntime.getActiveProgrammingLanguage());
    console.log('Screenshots count:', screenshotManager.getScreenshotsCount());

    if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
      sendToRenderer('analysis-result', {
        error: 'No Gemini API key configured. Add it in Settings.'
      });
      return;
    }

    if (!screenshotManager.hasScreenshots()) {
      sendToRenderer('analysis-result', {
        error: 'No screenshots to analyze. Take a screenshot first.'
      });
      return;
    }

    try {
      sendToRenderer('analysis-start');

      const { imageParts, entries } = await screenshotManager.buildImagePartsFromScreenshots({
        strict: true,
        includeIds: enabledScreenshotIds && enabledScreenshotIds.length > 0 ? enabledScreenshotIds : null
      });

      if (imageParts.length === 0) {
        sendToRenderer('analysis-result', {
          error: 'No enabled screenshots selected for analysis.'
        });
        return;
      }

      const onChunk = createStreamForwarder((payload) => {
        sendToRenderer('ai-stream-chunk', { actionId: 'screenAi', ...payload });
      });
      sendToRenderer('ai-stream-start', { actionId: 'screenAi' });

      const isDirectVisionProvider = geminiRuntime.getActiveAiProvider() === 'gemini';
      const ocrText = entries.length > 0
        ? (isDirectVisionProvider
          ? (ocrService.getCachedTextForEntries?.(entries) || '')
          : await ocrService.extractTextFromEntries(entries))
        : '';
      let responseMeta = null;
      let usedService = null;
      const rawText = await geminiRuntime.executeWithKeyFailover((geminiService, meta) => {
        if (!geminiService) {
          throw new Error('AI service not initialized. Please check your settings.');
        }
        usedService = geminiService;
        responseMeta = meta;

        return geminiService.analyzeScreenshots(
          imageParts,
          ocrText,
          { contextStringOverride: contextString, onChunk }
        );
      });
      const text = appendModelAttribution(rawText, responseMeta, usedService, onChunk);

      chatContext.push({
        type: 'analysis',
        content: text,
        timestamp: new Date().toISOString(),
        screenshotCount: imageParts.length
      });

      sendToRenderer('ai-stream-end', { actionId: 'screenAi' });
      sendToRenderer('analysis-result', { text });
    } catch (error) {
      console.error('Analysis error details:', error);

      sendToRenderer('ai-stream-end', { actionId: 'screenAi' });
      sendToRenderer('analysis-result', {
        error: mapGeminiErrorMessage(error, 'Analysis failed')
      });
    }
  }

  async function analyzeForMeeting() {
    await analyzeForMeetingWithContext();
  }

  ipcMain.handle('get-screenshots-count', () => {
    return screenshotManager.getScreenshotsCount();
  });

  ipcMain.handle('get-window-bounds', (event) => {
    const { BrowserWindow } = require('electron');
    const win = event?.sender ? BrowserWindow.fromWebContents(event.sender) : null;
    if (win && !win.isDestroyed()) {
      return win.getBounds();
    }
    return windowController.getWindowBounds();
  });

  ipcMain.handle('set-window-bounds', (_event, nextBounds) => {
    return windowController.setWindowBounds(nextBounds);
  });

  ipcMain.handle('set-window-focusable', (event, enabled) => {
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { success: false };
    }

    const shouldFocus = Boolean(enabled);
    if (shouldFocus) {
      if (typeof win.setFocusable === 'function') {
        win.setFocusable(true);
      }
      if (typeof win.focus === 'function') {
        win.focus();
      }
    } else {
      if (typeof win.blur === 'function' && typeof win.isFocused === 'function' && win.isFocused()) {
        win.blur();
      }
      if (typeof win.setFocusable === 'function') {
        win.setFocusable(false);
      }
    }

    return { success: true, focusable: shouldFocus };
  });

  ipcMain.handle('copy-to-clipboard', (_event, text) => {
    try {
      const { clipboard } = require('electron');
      clipboard.writeText(String(text ?? ''));
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('move-window-by', (event, { deltaX, deltaY, width, height } = {}) => {
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
      const bounds = win.getBounds();
      const nextX = Math.round(bounds.x + (Number(deltaX) || 0));
      const nextY = Math.round(bounds.y + (Number(deltaY) || 0));
      const lockedWidth = Number.isFinite(Number(width)) && Number(width) > 0
        ? Math.round(Number(width))
        : bounds.width;
      const lockedHeight = Number.isFinite(Number(height)) && Number(height) > 0
        ? Math.round(Number(height))
        : bounds.height;
      win.setBounds({ x: nextX, y: nextY, width: lockedWidth, height: lockedHeight }, false);
      return { success: true, x: nextX, y: nextY, width: lockedWidth, height: lockedHeight };
    }
    return { success: false };
  });

  ipcMain.handle('resize-window-by', (event, { direction = 'se', deltaX = 0, deltaY = 0, minWidth = 480, minHeight = 70 } = {}) => {
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) {
      return { success: false };
    }

    const bounds = win.getBounds();
    let { x, y, width, height } = bounds;
    const dx = Math.round(Number(deltaX) || 0);
    const dy = Math.round(Number(deltaY) || 0);
    const dir = String(direction || 'se').toLowerCase();

    if (dir.includes('e')) {
      width = Math.max(minWidth, bounds.width + dx);
    }
    if (dir.includes('s')) {
      height = Math.max(minHeight, bounds.height + dy);
    }
    if (dir.includes('w')) {
      const nextWidth = Math.max(minWidth, bounds.width - dx);
      x = bounds.x + (bounds.width - nextWidth);
      width = nextWidth;
    }
    if (dir.includes('n')) {
      const nextHeight = Math.max(minHeight, bounds.height - dy);
      y = bounds.y + (bounds.height - nextHeight);
      height = nextHeight;
    }

    win.setBounds({ x, y, width, height }, false);
    return { success: true, bounds: win.getBounds() };
  });

  ipcMain.handle('set-window-size-preset', (_event, payload = {}) => {
    const preset = typeof payload === 'number' ? payload : payload?.preset;
    return windowController.setWindowSizePreset(preset);
  });

  ipcMain.handle('toggle-stealth', () => {
    return windowController.toggleStealthMode();
  });

  ipcMain.handle('toggle-click-through', (_event, enabled) => {
    if (typeof enabled === 'boolean') {
      return windowController.setClickThrough(enabled);
    }
    return windowController.toggleClickThrough();
  });

  ipcMain.handle('get-click-through-status', () => {
    return {
      success: true,
      clickThroughEnabled: windowController.isClickThroughEnabled?.() ?? false
    };
  });

  ipcMain.handle('toggle-pointer-visibility', (_event, mode) => {
    if (typeof mode === 'string') {
      return windowController.setPointerMode?.(mode) ?? { success: true, mode };
    }
    return windowController.togglePointerVisibility?.() ?? { success: true, mode: 'stealth' };
  });

  ipcMain.handle('get-pointer-visibility-status', () => {
    const mode = windowController.getPointerMode ? windowController.getPointerMode() : 'stealth';
    return {
      success: true,
      mode,
      isStealth: mode === 'stealth',
      isHidden: mode === 'hidden',
      isSystem: mode === 'system'
    };
  });

  ipcMain.handle('dock-to-top', () => {
    return windowController.dockToTop();
  });

  ipcMain.handle('emergency-hide', (_event, options) => {
    return windowController.emergencyHide(options);
  });

  ipcMain.handle('toggle-panic-mode', (_event, options) => {
    return windowController.emergencyHide(options);
  });

  ipcMain.handle('get-panic-mode-status', () => {
    return {
      success: true,
      isPanicActive: windowController.isPanicModeActive?.() ?? false
    };
  });

  ipcMain.handle('toggle-screen-share-shield', (_event, enabled) => {
    return windowController.toggleScreenShareShield(enabled);
  });

  ipcMain.handle('get-screen-share-shield-status', () => {
    return {
      success: true,
      screenShareShieldActive: windowController.isScreenShareShieldActive?.() ?? false
    };
  });

  ipcMain.handle('take-stealth-screenshot', async () => {
    return screenshotManager.takeStealthScreenshot();
  });

  ipcMain.handle('analyze-stealth', async () => {
    return analyzeForMeeting();
  });

  ipcMain.handle('analyze-stealth-with-context', async (_event, context) => {
    return analyzeForMeetingWithContext(context);
  });

  ipcMain.handle('ask-ai-with-session-context', async (_event, payload = {}) => {
    const mode = typeof payload?.mode === 'string' && payload.mode ? payload.mode : 'best-next-answer';

    try {
      assemblyAiService.flushAllSttHistoryBuffers('pre-ask-ai');

      if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
        throw new Error('No Gemini API key configured. Add it in Settings.');
      }

      const transcriptContext = typeof payload?.transcriptContext === 'string'
        ? payload.transcriptContext.trim()
        : '';
      const sessionSummary = typeof payload?.sessionSummary === 'string'
        ? payload.sessionSummary.trim()
        : '';
      const contextString = typeof payload?.contextString === 'string'
        ? payload.contextString.trim()
        : '';
      const enabledScreenshotIds = Array.isArray(payload?.enabledScreenshotIds)
        ? payload.enabledScreenshotIds.filter((id) => typeof id === 'string' && id.trim().length > 0)
        : null;

      if (!transcriptContext && !contextString && !screenshotManager.hasScreenshots()) {
        return {
          success: false,
          error: 'No transcript or screenshots available yet. Start transcription or capture a screenshot first.',
          mode,
          usedScreenshots: false
        };
      }

      const currentAppState = getAppState?.() || {};
      const candidateResume = currentAppState.candidateResume || '';
      const jobDescription = currentAppState.jobDescription || '';
      const companyInfo = currentAppState.companyInfo || '';
      const projectDetails = currentAppState.projectDetails || '';
      const oaModeEnabled = Boolean(payload.oaModeEnabled ?? currentAppState.oaModeEnabled);

      // Record in separate Q&A companion window so main overlay stays clean
      const questionText = transcriptContext || contextString || (screenshotManager.hasScreenshots() ? 'Screen Solution Analysis' : 'Interview Question');
      const qaId = qaManager?.recordQuestion({
        question: questionText,
        source: screenshotManager.hasScreenshots() ? 'screen' : 'voice',
        sessionSummary
      });

      const onChunk = createStreamForwarder((payload) => {
        sendToRenderer('ai-stream-chunk', { actionId: 'askAi', ...payload });
        // Live Q&A view may briefly show pre-failover text; finalizeAnswer overwrites it.
        if (qaId && !payload.reset) {
          qaManager?.appendChunk(qaId, payload.text);
        }
      });
      sendToRenderer('ai-stream-start', { actionId: 'askAi' });

      let usedScreenshots = false;
      let usedScreenshotCount = 0;
      let text = '';

      if (screenshotManager.hasScreenshots()) {
        const { imageParts, entries } = await screenshotManager.buildImagePartsFromScreenshots({
          strict: false,
          includeIds: enabledScreenshotIds && enabledScreenshotIds.length > 0 ? enabledScreenshotIds : null
        });

        if (imageParts.length > 0) {
          usedScreenshots = true;
          usedScreenshotCount = imageParts.length;
          // Extract OCR text from screenshot entries; skip blocking OCR for direct-vision Gemini
          const isDirectVisionProvider = geminiRuntime.getActiveAiProvider() === 'gemini';
          const ocrText = entries.length > 0
            ? (isDirectVisionProvider
              ? (ocrService.getCachedTextForEntries?.(entries) || '')
              : await ocrService.extractTextFromEntries(entries))
            : '';
          let responseMeta = null;
          let usedService = null;
          const rawText = await geminiRuntime.executeWithKeyFailover((geminiService, meta) => {
            if (!geminiService) {
              throw new Error('AI service not initialized. Please check your settings.');
            }
            usedService = geminiService;
            responseMeta = meta;

            return geminiService.askAiWithSessionContextAndScreenshots(imageParts, {
              contextString,
              transcriptContext: [
                transcriptContext,
                ocrText ? `=== SCREEN CONTENT (OCR EXTRACTED) ===\n${ocrText}` : ''
              ].filter(Boolean).join('\n\n'),
              sessionSummary,
              screenshotCount: imageParts.length,
              mode,
              candidateResume,
              jobDescription,
              companyInfo,
              projectDetails,
              oaModeEnabled,
              onChunk
            });
          });
          text = appendModelAttribution(rawText, responseMeta, usedService, onChunk);
        }
      }

      if (!text) {
        let responseMeta = null;
        let usedService = null;
        const rawText = await geminiRuntime.executeWithKeyFailover((geminiService, meta) => {
          if (!geminiService) {
            throw new Error('AI service not initialized. Please check your settings.');
          }
          usedService = geminiService;
          responseMeta = meta;

          return geminiService.askAiWithSessionContext({
            contextString,
            transcriptContext,
            sessionSummary,
            screenshotCount: usedScreenshots ? usedScreenshotCount : 0,
            mode,
            candidateResume,
            jobDescription,
            companyInfo,
            projectDetails,
            oaModeEnabled,
            onChunk
          });
        });
        text = appendModelAttribution(rawText, responseMeta, usedService, onChunk);
      }

      if (qaId && text) {
        qaManager?.finalizeAnswer(qaId, text);
      }

      chatContext.push({
        type: 'ask-ai',
        content: text,
        timestamp: new Date().toISOString(),
        screenshotCount: usedScreenshots ? usedScreenshotCount : 0
      });

      sendToRenderer('ai-stream-end', { actionId: 'askAi' });
      return { success: true, text, mode, usedScreenshots };
    } catch (error) {
      console.error('Error in ask-ai-with-session-context:', error);
      sendToRenderer('ai-stream-end', { actionId: 'askAi' });
      return {
        success: false,
        error: mapGeminiErrorMessage(error, 'Ask AI failed'),
        mode,
        usedScreenshots: false
      };
    }
  });

  ipcMain.handle('clear-stealth', () => {
    chatContext = [];
    return screenshotManager.clearStealth();
  });

  ipcMain.handle('close-app', () => {
    setTimeout(() => {
      quitApplication();
    }, 0);

    return { success: true };
  });

  ipcMain.handle('add-voice-transcript', async (_event, transcript) => {
    const geminiService = geminiRuntime.getService();
    if (geminiService) {
      geminiService.addToHistory('user', transcript);
    }

    return { success: true };
  });

  ipcMain.handle('suggest-response', async (_event, context) => {
    try {
      assemblyAiService.flushAllSttHistoryBuffers('pre-suggest');
      if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
        throw new Error('No Gemini API key configured. Add it in Settings.');
      }

      const payload = typeof context === 'object' && context !== null
        ? context
        : { context };
      const contextPrompt = typeof payload.context === 'string'
        ? payload.context
        : 'Current meeting conversation';
      const contextStringOverride = typeof payload.contextString === 'string'
        ? payload.contextString
        : '';

      const onChunk = createStreamForwarder((payload) => {
        sendToRenderer('ai-stream-chunk', { actionId: 'suggest', ...payload });
      });
      sendToRenderer('ai-stream-start', { actionId: 'suggest' });

      const currentAppState = getAppState?.() || {};
      const candidateResume = currentAppState.candidateResume || '';
      const jobDescription = currentAppState.jobDescription || '';
      const companyInfo = currentAppState.companyInfo || '';
      const projectDetails = currentAppState.projectDetails || '';

      let responseMeta = null;
      let usedService = null;
      const rawSuggestions = await geminiRuntime.executeWithKeyFailover((geminiService, meta) => {
        if (!geminiService) {
          throw new Error('AI service not initialized');
        }
        usedService = geminiService;
        responseMeta = meta;

        return geminiService.suggestResponse(contextPrompt, {
          contextString: contextStringOverride,
          candidateResume,
          jobDescription,
          companyInfo,
          projectDetails,
          onChunk
        });
      });
      const suggestions = appendModelAttribution(rawSuggestions, responseMeta, usedService, onChunk);

      sendToRenderer('ai-stream-end', { actionId: 'suggest' });
      return { success: true, suggestions };
    } catch (error) {
      console.error('Error generating suggestions:', error);
      sendToRenderer('ai-stream-end', { actionId: 'suggest' });
      return { success: false, error: mapGeminiErrorMessage(error, 'Failed to generate suggestions') };
    }
  });

  ipcMain.handle('generate-meeting-notes', async (_event, payload = {}) => {
    try {
      assemblyAiService.flushAllSttHistoryBuffers('pre-notes');
      if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
        throw new Error('No Gemini API key configured. Add it in Settings.');
      }

      const contextStringOverride = typeof payload?.contextString === 'string'
        ? payload.contextString
        : '';

      const onChunk = createStreamForwarder((payload) => {
        sendToRenderer('ai-stream-chunk', { actionId: 'notes', ...payload });
      });
      sendToRenderer('ai-stream-start', { actionId: 'notes' });

      const notes = await geminiRuntime.executeWithKeyFailover((geminiService) => {
        if (!geminiService) {
          throw new Error('AI service not initialized');
        }

        return geminiService.generateMeetingNotes({
          contextString: contextStringOverride,
          onChunk
        });
      });

      sendToRenderer('ai-stream-end', { actionId: 'notes' });
      return { success: true, notes };
    } catch (error) {
      console.error('Error generating meeting notes:', error);
      sendToRenderer('ai-stream-end', { actionId: 'notes' });
      return { success: false, error: mapGeminiErrorMessage(error, 'Failed to generate meeting notes') };
    }
  });

  ipcMain.handle('generate-follow-up-email', async () => {
    try {
      assemblyAiService.flushAllSttHistoryBuffers('pre-followup');
      if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
        throw new Error('No Gemini API key configured. Add it in Settings.');
      }

      const email = await geminiRuntime.executeWithKeyFailover((geminiService) => {
        if (!geminiService) {
          throw new Error('AI service not initialized');
        }

        return geminiService.generateFollowUpEmail();
      });

      return { success: true, email };
    } catch (error) {
      console.error('Error generating email:', error);
      return { success: false, error: mapGeminiErrorMessage(error, 'Failed to generate follow-up email') };
    }
  });

  ipcMain.handle('answer-question', async (_event, payload) => {
    const question = typeof payload === 'string' ? payload : (payload?.question || '');
    const actionId = (typeof payload === 'object' && payload?.actionId) ? payload.actionId : 'answerQuestion';
    const contextString = typeof payload?.contextString === 'string' ? payload.contextString : '';

    try {
      assemblyAiService.flushAllSttHistoryBuffers('pre-answer');
      if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
        throw new Error('No Gemini API key configured. Add it in Settings.');
      }

      const qaId = qaManager?.recordQuestion({
        question: question || 'Direct Question (/btw)',
        source: 'manual',
        sessionSummary: ''
      });

      const onChunk = createStreamForwarder((payload) => {
        sendToRenderer('ai-stream-chunk', { actionId, ...payload });
        // Live Q&A view may briefly show pre-failover text; finalizeAnswer overwrites it.
        if (qaId && !payload.reset) {
          qaManager?.appendChunk(qaId, payload.text);
        }
      });
      sendToRenderer('ai-stream-start', { actionId });

      const currentAppState = getAppState?.() || {};
      const candidateResume = currentAppState.candidateResume || '';
      const jobDescription = currentAppState.jobDescription || '';
      const companyInfo = currentAppState.companyInfo || '';
      const projectDetails = currentAppState.projectDetails || '';

      let responseMeta = null;
      let usedService = null;
      const rawAnswer = await geminiRuntime.executeWithKeyFailover((geminiService, meta) => {
        if (!geminiService) {
          throw new Error('AI service not initialized');
        }
        usedService = geminiService;
        responseMeta = meta;

        return geminiService.answerQuestion(question, {
          contextString,
          candidateResume,
          jobDescription,
          companyInfo,
          projectDetails,
          onChunk
        });
      });
      const answer = appendModelAttribution(rawAnswer, responseMeta, usedService, onChunk);

      if (qaId && answer) {
        qaManager?.finalizeAnswer(qaId, answer);
      }

      sendToRenderer('ai-stream-end', { actionId });
      return { success: true, answer };
    } catch (error) {
      console.error('Error answering question:', error);
      sendToRenderer('ai-stream-end', { actionId });
      return { success: false, error: mapGeminiErrorMessage(error, 'Failed to answer question') };
    }
  });

  ipcMain.handle('get-conversation-insights', async (_event, payload = {}) => {
    try {
      assemblyAiService.flushAllSttHistoryBuffers('pre-insights');
      if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
        throw new Error('No Gemini API key configured. Add it in Settings.');
      }

      const contextStringOverride = typeof payload?.contextString === 'string'
        ? payload.contextString
        : '';

      const onChunk = createStreamForwarder((payload) => {
        sendToRenderer('ai-stream-chunk', { actionId: 'insights', ...payload });
      });
      sendToRenderer('ai-stream-start', { actionId: 'insights' });

      const insights = await geminiRuntime.executeWithKeyFailover((geminiService) => {
        if (!geminiService) {
          throw new Error('AI service not initialized');
        }

        return geminiService.getConversationInsights({
          contextString: contextStringOverride,
          onChunk
        });
      });

      sendToRenderer('ai-stream-end', { actionId: 'insights' });
      return { success: true, insights };
    } catch (error) {
      console.error('Error getting insights:', error);
      sendToRenderer('ai-stream-end', { actionId: 'insights' });
      return { success: false, error: mapGeminiErrorMessage(error, 'Failed to get conversation insights') };
    }
  });

  ipcMain.handle('clear-conversation-history', async () => {
    const geminiService = geminiRuntime.getService();

    try {
      assemblyAiService.resetSttHistoryBuffers();
      if (geminiService) {
        geminiService.clearHistory();
      }

      chatContext = [];
      return { success: true };
    } catch (error) {
      console.error('Error clearing history:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('get-conversation-history', async () => {
    const geminiService = geminiRuntime.getService();

    try {
      if (!geminiService) {
        return { success: true, history: [] };
      }

      return { success: true, history: geminiService.conversationHistory };
    } catch (error) {
      console.error('Error getting history:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('cancel-ai-request', () => {
    try {
      geminiRuntime.cancelActiveRequests?.();
      sendToRenderer('ai-stream-end', { cancelled: true });
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('translate-code-snippet', async (_event, payload = {}) => {
    try {
      const code = String(payload?.code || '').trim();
      const targetLanguage = String(payload?.targetLanguage || 'Python').trim();
      const sourceLanguage = String(payload?.sourceLanguage || '').trim();
      const questionContext = String(payload?.questionContext || '').trim();
      if (!code) {
        return { success: false, error: 'No code snippet provided' };
      }
      if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
        throw new Error('No Gemini API key configured. Add it in Settings.');
      }
      const prompt = buildCodeTranslatePrompt({
        code,
        sourceLanguage,
        targetLanguage,
        questionContext
      });
      const result = await geminiRuntime.executeWithKeyFailover((service) => {
        if (!service || typeof service.generateText !== 'function') {
          throw new Error('AI service not initialized');
        }
        return service.generateText(prompt);
      });
      const text = String(result?.text || result || '').trim();
      const fenceMatch = text.match(/```([a-zA-Z0-9_\-+]*)\r?\n([\s\S]*?)```/);
      return {
        success: true,
        lang: (fenceMatch?.[1] || targetLanguage).trim(),
        code: (fenceMatch?.[2] || text).trim()
      };
    } catch (error) {
      return { success: false, error: mapGeminiErrorMessage(error, 'Code translation failed') };
    }
  });

  ipcMain.handle('ask-follow-up-question', async (_event, payload = {}) => {
    const question = String(payload?.question || '').trim();
    if (!question) {
      return { success: false, error: 'Empty follow-up question' };
    }
    const qaId = qaManager?.recordQuestion?.({
      question,
      source: 'manual',
      isEvaluating: true
    });
    try {
      if (geminiRuntime.getActiveAiProvider() === 'gemini' && !geminiRuntime.hasApiKeys()) {
        throw new Error('No Gemini API key configured. Add it in Settings.');
      }
      const appState = typeof getAppState === 'function' ? getAppState() : null;
      const parentContext = payload?.parentQuestion
        ? `Previous question: ${payload.parentQuestion}\nPrevious answer summary: ${String(payload.parentAnswer || '').slice(0, 600)}`
        : '';
      const onChunk = createStreamForwarder(({ text }) => {
        if (qaId && qaManager?.appendChunk) {
          qaManager.appendChunk(qaId, text);
        }
      });
      const answer = await geminiRuntime.executeWithKeyFailover((service) => {
        if (!service) {
          throw new Error('AI service not initialized');
        }
        return service.answerQuestion(question, {
          contextString: parentContext,
          candidateResume: appState?.candidateResume || '',
          jobDescription: appState?.jobDescription || '',
          companyInfo: appState?.companyInfo || '',
          projectDetails: appState?.projectDetails || '',
          onChunk
        });
      });
      if (qaId && qaManager?.finalizeAnswer) {
        qaManager.finalizeAnswer(qaId, answer);
      }
      return { success: true, id: qaId, answer };
    } catch (error) {
      const msg = mapGeminiErrorMessage(error, 'Follow-up failed');
      if (qaId && qaManager?.finalizeAnswer) {
        qaManager.finalizeAnswer(qaId, `Error: ${msg}`);
      }
      return { success: false, error: msg };
    }
  });
}

module.exports = {
  registerAssistantIpc
};
