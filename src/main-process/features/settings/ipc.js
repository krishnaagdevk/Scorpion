const { ensureOpenCodeReady, resolveOpenCodeCommand } = require('../../../services/ai/opencode-installer');
const fs = require('fs');
const { validateBaseUrl } = require('../../../services/ai/url-policy');
const { installAntigravityCli, getInstallSource } = require('../../../services/ai/antigravity-installer');
const { isAntigravityInstalled } = require('../../../services/ai/antigravity-service');

// Secrets never travel to the renderer. It gets a hint ("••••abcd") and sends
// back '' to keep the stored value, new text to replace it, or DELETE to clear.
const CLEAR_SECRET_TOKEN = 'DELETE';

function maskSecret(value) {
  const v = String(value || '').trim();
  return v ? `••••${v.slice(-4)}` : '';
}

function resolveSecret(incoming, current) {
  const next = String(incoming ?? '').trim();
  if (next === CLEAR_SECRET_TOKEN) return '';
  return next === '' ? String(current || '').trim() : next;
}

function registerSettingsIpc({
  ipcMain,
  app,
  getAppEnvironment,
  setAppEnvironment,
  getAppState,
  setAppState,
  getAppStatePath,
  saveApplicationEnvironment,
  saveAppState,
  geminiRuntime,
  windowController,
  getAssemblyAiSpeechModel,
  setAssemblyAiSpeechModel,
  keyboardShortcuts,
  assemblyAiSpeechModels,
  defaultAssemblyAiSpeechModel,
  sendToRenderer
}) {
  ipcMain.handle('get-settings', () => {
    const appEnvironment = getAppEnvironment();
    const appState = getAppState();
    const geminiApiKey = typeof appState?.geminiApiKey === 'string' ? appState.geminiApiKey : '';
    const assemblyAiApiKey = typeof appState?.assemblyAiApiKey === 'string' ? appState.assemblyAiApiKey : '';
    const openaiCompatibleApiKey = geminiRuntime.getActiveOpenAiCompatibleApiKey?.() || '';
    const geminiKeyList = geminiApiKey.split(',').map((value) => value.trim()).filter(Boolean);

    // Trigger non-blocking background refresh if caches are still empty (never block renderer startup)
    if ((geminiRuntime.getAntigravityModelEntries?.() || []).length === 0) {
      geminiRuntime.refreshAntigravityModels?.().catch(() => {});
    }

    const resolvedOcCmd = resolveOpenCodeCommand();
    const opencodeInstalled = resolvedOcCmd !== 'opencode' && fs.existsSync(resolvedOcCmd);
    if (opencodeInstalled && (geminiRuntime.getOpenCodeModelEntries?.() || []).length === 0) {
      geminiRuntime.refreshOpenCodeModels?.().catch(() => {});
    }

    return {
      aiProvider: geminiRuntime.getActiveAiProvider(),
      aiProviderOrder: geminiRuntime.getAiProviderOrder?.() || [],
      defaultAiProviderOrder: geminiRuntime.getDefaultAiProviderOrder?.() || [],
      geminiApiKey: '',
      assemblyAiApiKey: '',
      geminiApiKeyHint: geminiKeyList.length > 1
        ? `${geminiKeyList.length} keys (${maskSecret(geminiKeyList[0])})`
        : maskSecret(geminiKeyList[0]),
      assemblyAiApiKeyHint: maskSecret(assemblyAiApiKey),
      openaiCompatibleApiKeyHint: maskSecret(openaiCompatibleApiKey),
      hasGeminiApiKeys: geminiKeyList.length > 0,
      hasAssemblyAiApiKey: assemblyAiApiKey.length > 0,
      geminiModel: geminiRuntime.getActiveGeminiModel(),
      geminiModels: geminiRuntime.getGeminiModels(),
      defaultGeminiModel: geminiRuntime.getDefaultGeminiModel(),
      openaiCompatibleApiKey: '',
      openaiCompatibleBaseUrl: geminiRuntime.getActiveOpenAiCompatibleBaseUrl?.() || '',
      openaiCompatibleModel: geminiRuntime.getActiveOpenAiCompatibleModel?.() || '',
      defaultOpenAiCompatibleBaseUrl: geminiRuntime.getDefaultOpenAiCompatibleBaseUrl?.() || 'https://api.openai.com/v1',
      defaultOpenAiCompatibleModel: geminiRuntime.getDefaultOpenAiCompatibleModel?.() || 'gpt-4o-mini',
      antigravityModel: geminiRuntime.getActiveAntigravityModel?.() || '',
      antigravityModels: geminiRuntime.getAntigravityModels?.() || [],
      antigravityModelEntries: geminiRuntime.getAntigravityModelEntries?.() || [],
      defaultAntigravityModel: geminiRuntime.getDefaultAntigravityModel?.() || '',
      opencodeModel: geminiRuntime.getActiveOpenCodeModel?.() || '',
      opencodeModels: geminiRuntime.getOpenCodeModels?.() || [],
      opencodeModelEntries: geminiRuntime.getOpenCodeModelEntries?.() || [],
      freeOpenCodeModels: geminiRuntime.getFreeOpenCodeModels?.() || [],
      defaultOpenCodeModel: geminiRuntime.getDefaultOpenCodeModel?.() || '',
      opencodeInstalled,
      ollamaBaseUrl: geminiRuntime.getActiveOllamaBaseUrl(),
      ollamaModel: geminiRuntime.getActiveOllamaModel(),
      defaultOllamaBaseUrl: geminiRuntime.getDefaultOllamaBaseUrl(),
      defaultOllamaModel: geminiRuntime.getDefaultOllamaModel(),
      cliAgentType: geminiRuntime.getActiveCliAgentType?.() || 'codex',
      cliAgentCmd: geminiRuntime.getActiveCliAgentCmd?.() || '',
      cliAgentTypes: geminiRuntime.getCliAgentTypes?.() || ['codex', 'claude-code', 'custom'],
      programmingLanguage: geminiRuntime.getActiveProgrammingLanguage(),
      programmingLanguages: geminiRuntime.getProgrammingLanguages(),
      defaultProgrammingLanguage: geminiRuntime.getDefaultProgrammingLanguage(),
      assemblyAiSpeechModels,
      defaultAssemblyAiSpeechModel,
      assemblyAiSpeechModel: getAssemblyAiSpeechModel(),
      keyboardShortcuts,
      hideFromScreenCapture: appEnvironment.hideFromScreenCapture,
      startHidden: appEnvironment.startHidden,
      windowOpacityLevel: windowController.getWindowOpacityLevel(),
      candidateResume: appState?.candidateResume || '',
      jobDescription: appState?.jobDescription || '',
      companyInfo: appState?.companyInfo || '',
      projectDetails: appState?.projectDetails || '',
      autoCopilotEnabled: Boolean(appState?.autoCopilotEnabled),
      oaModeEnabled: Boolean(appState?.oaModeEnabled),
      wipeHistoryOnExit: Boolean(appState?.wipeHistoryOnExit),
      hasCompletedInitialChecks: Boolean(appState?.hasCompletedInitialChecks),
      themePreference: appState?.themePreference === 'dark' || appState?.themePreference === 'light'
        ? appState.themePreference
        : null
    };
  });

  // Ollama model list is fetched here so the renderer needs no network access (CSP connect-src 'none').
  ipcMain.handle('fetch-ollama-models', async (_event, baseUrl) => {
    try {
      const base = validateBaseUrl(String(baseUrl || '').trim() || 'http://localhost:11434', 'Ollama base URL');
      const response = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`Ollama API returned ${response.status}`);
      const data = await response.json();
      const models = (Array.isArray(data.models) ? data.models : [])
        .map((m) => ({ name: String(m?.name || '') }))
        .filter((m) => m.name);
      return { success: true, models };
    } catch (error) {
      return { success: false, error: error.message, models: [] };
    }
  });

  ipcMain.handle('set-theme-preference', (_event, payload = {}) => {
    try {
      const requestedTheme = typeof payload === 'string'
        ? payload
        : payload?.theme;
      const normalizedTheme = String(requestedTheme || '').trim().toLowerCase();
      const themePreference = normalizedTheme === 'dark' ? 'dark' : 'light';

      const updatedAppState = saveAppState(app, { themePreference });
      setAppState(updatedAppState);

      return { success: true, themePreference };
    } catch (error) {
      console.error('Error saving theme preference:', error);
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('get-cli-status', async () => {
    const resolvedOcCmd = resolveOpenCodeCommand();
    return {
      antigravity: await isAntigravityInstalled().catch(() => false),
      opencode: resolvedOcCmd !== 'opencode' && fs.existsSync(resolvedOcCmd)
    };
  });

  // Runs the vendor's installer, so the user must confirm here in the main
  // process; a compromised renderer cannot trigger it silently.
  ipcMain.handle('install-antigravity-cli', async () => {
    try {
      if (await isAntigravityInstalled().catch(() => false)) {
        return { success: true, alreadyInstalled: true };
      }
      const { dialog } = require('electron');
      const { url } = getInstallSource();
      const { response } = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Install', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Install Antigravity CLI',
        message: 'Install the Antigravity CLI (agy)?',
        detail: `Scorpion will download Google's official installer script from:\n${url}\n\nand run it on this computer. Only continue if you trust that source.`
      });
      if (response !== 0) {
        return { success: false, cancelled: true, error: 'Installation cancelled.' };
      }

      const result = await installAntigravityCli();
      if (result.success && geminiRuntime.getActiveAiProvider() === 'antigravity') {
        geminiRuntime.initializeAntigravityService(
          geminiRuntime.getActiveProgrammingLanguage(),
          geminiRuntime.getActiveAntigravityModel?.()
        );
        geminiRuntime.refreshAntigravityModels?.().catch(() => {});
      }
      return result;
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('refresh-antigravity-models', async () => {
    try {
      const result = await geminiRuntime.refreshAntigravityModels?.();
      return { success: true, ...(result || {}) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('ensure-opencode-ready', async () => {
    try {
      const result = await ensureOpenCodeReady({
        onProgress: (status) => {
          if (typeof sendToRenderer === 'function') {
            sendToRenderer('opencode-setup-status', status);
          }
        },
        syncModelsFn: () => geminiRuntime.refreshOpenCodeModels?.()
      });

      const activeModel = geminiRuntime.getActiveOpenCodeModel?.() || geminiRuntime.getDefaultOpenCodeModel?.() || '';
      if (result.success && activeModel) {
        const currentAppState = getAppState?.() || {};
        if (!currentAppState.opencodeModel) {
          const updated = saveAppState(app, { opencodeModel: activeModel });
          setAppState(updated);
        }
        if (geminiRuntime.getActiveAiProvider() === 'opencode') {
          geminiRuntime.initializeOpenCodeService(geminiRuntime.getActiveProgrammingLanguage(), activeModel);
        }
      }

      return {
        ...result,
        entries: geminiRuntime.getOpenCodeModelEntries?.() || [],
        freeModels: geminiRuntime.getFreeOpenCodeModels?.() || [],
        defaultModel: geminiRuntime.getDefaultOpenCodeModel?.() || '',
        activeModel
      };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('save-settings', async (_event, settings = {}) => {
    console.log('IPC: save-settings called');

    try {
      // Validate before mutating any runtime state so a bad URL leaves settings untouched.
      if (String(settings.openaiCompatibleBaseUrl || '').trim()) {
        validateBaseUrl(settings.openaiCompatibleBaseUrl, 'OpenAI-compatible base URL');
      }
      if (String(settings.ollamaBaseUrl || '').trim()) {
        validateBaseUrl(settings.ollamaBaseUrl, 'Ollama base URL');
      }

      const appEnvironment = getAppEnvironment();
      const currentAppState = getAppState?.() || {};
      const nextAiProvider = geminiRuntime.setActiveAiProvider(settings.aiProvider);
      const nextAiProviderOrder = Array.isArray(settings.aiProviderOrder)
        ? geminiRuntime.setAiProviderOrder?.(settings.aiProviderOrder)
        : geminiRuntime.getAiProviderOrder?.();
      const nextGeminiApiKey = resolveSecret(settings.geminiApiKey, currentAppState?.geminiApiKey);
      const nextAssemblyAiApiKey = resolveSecret(settings.assemblyAiApiKey, currentAppState?.assemblyAiApiKey);
      const nextOpenAiCompatibleKeyInput = resolveSecret(
        settings.openaiCompatibleApiKey,
        geminiRuntime.getActiveOpenAiCompatibleApiKey?.()
      );
      const nextGeminiModel = geminiRuntime.setActiveGeminiModel(settings.geminiModel);
      const nextOpenAiCompatibleApiKey = geminiRuntime.setActiveOpenAiCompatibleApiKey?.(nextOpenAiCompatibleKeyInput) || '';
      const nextOpenAiCompatibleBaseUrl = geminiRuntime.setActiveOpenAiCompatibleBaseUrl?.(settings.openaiCompatibleBaseUrl) || '';
      const nextOpenAiCompatibleModel = geminiRuntime.setActiveOpenAiCompatibleModel?.(settings.openaiCompatibleModel) || '';
      const nextAntigravityModel = geminiRuntime.setActiveAntigravityModel?.(settings.antigravityModel);
      const nextOpenCodeModel = geminiRuntime.setActiveOpenCodeModel?.(settings.opencodeModel);
      const nextOllamaBaseUrl = geminiRuntime.setActiveOllamaBaseUrl(settings.ollamaBaseUrl);
      const nextOllamaModel = geminiRuntime.setActiveOllamaModel(settings.ollamaModel);
      const nextCliAgentType = geminiRuntime.setActiveCliAgentType?.(settings.cliAgentType) || 'codex';
      const nextCliAgentCmd = geminiRuntime.setActiveCliAgentCmd?.(settings.cliAgentCmd) || '';
      const nextAssemblyModel = setAssemblyAiSpeechModel(settings.assemblyAiSpeechModel);
      const nextProgrammingLanguage = geminiRuntime.setActiveProgrammingLanguage(settings.programmingLanguage);
      const nextWindowOpacityLevel = windowController.setWindowOpacityLevel(settings.windowOpacityLevel);

      const updatedEnvironment = saveApplicationEnvironment(app, {
        hideFromScreenCapture: appEnvironment.hideFromScreenCapture,
        startHidden: appEnvironment.startHidden,
        maxScreenshots: appEnvironment.maxScreenshots,
        screenshotDelay: appEnvironment.screenshotDelay,
        nodeEnv: appEnvironment.nodeEnv,
        nodeOptions: appEnvironment.nodeOptions
      });

      const keyState = geminiRuntime.setKeys(nextGeminiApiKey, 0);
      const updatedAppState = saveAppState(app, {
        aiProvider: nextAiProvider,
        aiProviderOrder: nextAiProviderOrder,
        geminiApiKey: nextGeminiApiKey,
        assemblyAiApiKey: nextAssemblyAiApiKey,
        geminiApiKeyIndex: keyState.activeApiKeyIndex,
        geminiModel: nextGeminiModel,
        openaiCompatibleApiKey: nextOpenAiCompatibleApiKey,
        openaiCompatibleBaseUrl: nextOpenAiCompatibleBaseUrl,
        openaiCompatibleModel: nextOpenAiCompatibleModel,
        antigravityModel: nextAntigravityModel,
        opencodeModel: nextOpenCodeModel,
        ollamaBaseUrl: nextOllamaBaseUrl,
        ollamaModel: nextOllamaModel,
        cliAgentType: nextCliAgentType,
        cliAgentCmd: nextCliAgentCmd,
        assemblyAiSpeechModel: nextAssemblyModel,
        programmingLanguage: nextProgrammingLanguage,
        windowOpacityLevel: nextWindowOpacityLevel,
        candidateResume: typeof settings.candidateResume === 'string' ? settings.candidateResume.trim() : (currentAppState?.candidateResume || ''),
        jobDescription: typeof settings.jobDescription === 'string' ? settings.jobDescription.trim() : (currentAppState?.jobDescription || ''),
        companyInfo: typeof settings.companyInfo === 'string' ? settings.companyInfo.trim() : (currentAppState?.companyInfo || ''),
        projectDetails: typeof settings.projectDetails === 'string' ? settings.projectDetails.trim() : (currentAppState?.projectDetails || ''),
        autoCopilotEnabled: typeof settings.autoCopilotEnabled === 'boolean' ? settings.autoCopilotEnabled : Boolean(currentAppState?.autoCopilotEnabled),
        oaModeEnabled: typeof settings.oaModeEnabled === 'boolean' ? settings.oaModeEnabled : Boolean(currentAppState?.oaModeEnabled),
        wipeHistoryOnExit: typeof settings.wipeHistoryOnExit === 'boolean' ? settings.wipeHistoryOnExit : Boolean(currentAppState?.wipeHistoryOnExit)
      });

      setAppEnvironment(updatedEnvironment);
      setAppState(updatedAppState);

      console.log('Saved app state to:', getAppStatePath(app));
      console.log('Settings saved to:', updatedEnvironment.envPath);
      console.log('Applied AI provider:', nextAiProvider);
      console.log('Applied programming language:', nextProgrammingLanguage);
      console.log(`Applied window opacity level: ${nextWindowOpacityLevel}/10`);

      if (nextAiProvider === 'openai-compatible') {
        console.log(`Applied OpenAI-Compatible model: ${nextOpenAiCompatibleModel} at ${nextOpenAiCompatibleBaseUrl}`);
        geminiRuntime.initializeOpenAiCompatibleService?.(
          nextOpenAiCompatibleApiKey,
          nextOpenAiCompatibleBaseUrl,
          nextOpenAiCompatibleModel,
          nextProgrammingLanguage
        );
      } else if (nextAiProvider === 'ollama') {
        console.log(`Applied Ollama model: ${nextOllamaModel} at ${nextOllamaBaseUrl}`);
        geminiRuntime.initializeOllamaService(
          nextOllamaBaseUrl,
          nextOllamaModel,
          nextProgrammingLanguage
        );
      } else if (nextAiProvider === 'antigravity') {
        console.log(`Applied Antigravity AI provider (model: ${nextAntigravityModel})`);
        geminiRuntime.initializeAntigravityService(nextProgrammingLanguage, nextAntigravityModel);
      } else if (nextAiProvider === 'opencode') {
        console.log(`Applied OpenCode AI provider (model: ${nextOpenCodeModel || 'auto'})`);
        geminiRuntime.initializeOpenCodeService(nextProgrammingLanguage, nextOpenCodeModel);
        ensureOpenCodeReady({
          onProgress: (status) => {
            if (typeof sendToRenderer === 'function') {
              sendToRenderer('opencode-setup-status', status);
            }
          },
          syncModelsFn: () => geminiRuntime.refreshOpenCodeModels?.()
        }).then((readyRes) => {
          if (readyRes?.success) {
            const resolvedModel = geminiRuntime.getActiveOpenCodeModel?.() || geminiRuntime.getDefaultOpenCodeModel?.();
            if (resolvedModel) {
              geminiRuntime.initializeOpenCodeService(nextProgrammingLanguage, resolvedModel);
            }
          }
        }).catch(() => {});
      } else if (nextAiProvider === 'codex' || nextAiProvider === 'claude-code') {
        console.log(`Applied CLI agent provider: ${nextCliAgentType}`);
        geminiRuntime.initializeCliAgentService(
          nextCliAgentType || nextAiProvider,
          nextCliAgentCmd,
          nextProgrammingLanguage
        );
      } else {
        console.log(`Applied Gemini API key index: ${keyState.activeApiKeyIndex + 1}/${keyState.geminiApiKeys.length}`);
        geminiRuntime.initializeGeminiService(
          keyState.activeApiKey,
          nextGeminiModel,
          nextProgrammingLanguage
        );
      }

      return { success: true };
    } catch (error) {
      console.error('Error saving settings:', error);
      return { success: false, error: error.message };
    }
  });
}

module.exports = {
  registerSettingsIpc
};
