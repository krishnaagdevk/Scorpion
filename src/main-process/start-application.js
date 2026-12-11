const {
  app,
  dialog,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  screen,
  shell
} = require('electron');
const path = require('path');
const WebSocket = require('ws');

const {
  loadApplicationEnvironment,
  normalizeGeminiApiKeys,
  saveApplicationEnvironment
} = require('../bootstrap/environment');
const {
  getAssemblyAiSpeechModels,
  getDefaultAssemblyAiSpeechModel,
  getKeyboardShortcuts,
  resolveAssemblyAiSpeechModel
} = require('../config');
const {
  getAppStatePath,
  loadAppState,
  saveAppState
} = require('../services/state/app-state');
const { createAssistantWindow } = require('../windows/assistant/window');
const { createSafeSender } = require('./shared/safe-send');
const { createSecureIpc } = require('./shared/secure-ipc');
const { createGeminiRuntime } = require('./features/assistant/gemini-runtime');
const { createScreenshotManager } = require('./features/assistant/screenshot-manager');
const { registerAssistantIpc } = require('./features/assistant/ipc');
const { createAssemblyAiService } = require('../services/assembly-ai/service');
const { createOcrService } = require('../services/ocr/service');
const { registerAssemblyAiIpc } = require('../services/assembly-ai/ipc');
const { registerSettingsIpc } = require('./features/settings/ipc');
const { createWindowController } = require('./features/window/window-controller');
const { DEFAULT_WINDOW_OPACITY_LEVEL } = require('./features/window/window-constants');
const { logStartupConfiguration } = require('./startup-logging');
const { createMobileServer } = require('./features/mobile-server/server');
const { createQaManager } = require('./features/qa-history/qa-manager');
const { runAllReadinessChecks } = require('../services/system/system-readiness');
const { runPrivacyAudit } = require('../services/telemetry/environment-audit');
const { createSessionTelemetry } = require('../services/telemetry/session-telemetry');
const { createLicenseService, loadLicenseConfig } = require('../services/license/license-service');

// AI and transcription actions that need an active daily unlock (when the build enforces it).
const LICENSED_CHANNELS = new Set([
  'analyze-stealth',
  'analyze-stealth-with-context',
  'ask-ai-with-session-context',
  'suggest-response',
  'generate-meeting-notes',
  'generate-follow-up-email',
  'answer-question',
  'get-conversation-insights',
  'translate-code-snippet',
  'ask-follow-up-question',
  'start-voice-recognition',
  'transcribe-audio'
]);

function resolveStartupOptions(argv = process.argv) {
  const normalizedArgs = Array.isArray(argv)
    ? argv.map((value) => String(value || '').trim().toLowerCase())
    : [];

  const hasFlag = (flag) => normalizedArgs.includes(flag);

  return {
    startHidden: hasFlag('--start-hidden') || hasFlag('--background')
  };
}

async function startApplication() {
  if (typeof app.requestSingleInstanceLock === 'function' && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  if (typeof app.setName === 'function') {
    app.setName('Utility Host');
  }

  let appEnvironment = null;
  let appState = null;
  let isShuttingDown = false;
  const startupOptions = resolveStartupOptions();
  const sessionTelemetry = createSessionTelemetry();

  const geminiRuntime = createGeminiRuntime();

  const assemblyAiSpeechModels = getAssemblyAiSpeechModels();
  const defaultAssemblyAiSpeechModel = getDefaultAssemblyAiSpeechModel();
  const keyboardShortcuts = getKeyboardShortcuts();
  let activeAssemblyAiSpeechModel = defaultAssemblyAiSpeechModel;

  let screenshotManager = null;
  let windowController = null;
  const ocrService = createOcrService();

  const baseSendToRenderer = createSafeSender(() => {
    if (!windowController) {
      return null;
    }

    return windowController.getMainWindow();
  });

  const license = createLicenseService({
    config: loadLicenseConfig({ isPackaged: app.isPackaged }),
    dir: path.dirname(getAppStatePath(app)),
    openExternal: (url) => shell.openExternal(url),
    onChange: (status) => baseSendToRenderer('license-status-changed', status)
  });

  // Wraps ipcMain so licensed channels answer "locked" until the user has unlocked today.
  const secureIpc = createSecureIpc(ipcMain);
  const licensedIpc = {
    handle: (channel, handler) => secureIpc.handle(
      channel,
      LICENSED_CHANNELS.has(channel)
        ? (event, ...args) => {
          if (license.isUnlocked()) return handler(event, ...args);
          baseSendToRenderer('license-status-changed', license.getStatus());
          return { success: false, locked: true, error: 'Daily unlock required.' };
        }
        : handler
    ),
    on: (...args) => secureIpc.on(...args)
  };

  // Mobile server reports its own status (listening, URLs, client count) to
  // the desktop renderer via the un-augmented sender — we don't want it
  // bouncing back to mobile clients.
  const enableMobileServer = process.env.SCORPION_ENABLE_MOBILE_SERVER === 'true';
  const mobileServer = enableMobileServer
    ? createMobileServer({
        getGeminiRuntime:     () => geminiRuntime,
        getScreenshotManager: () => screenshotManager,
        notifyDesktop:        baseSendToRenderer,
        isUnlocked:           () => license.isUnlocked()
      })
    : {
        broadcast: () => {},
        getStatus: () => ({
          listening: false,
          port: 7823,
          host: '127.0.0.1',
          allowLan: false,
          authRequired: true,
          urls: [],
          clientCount: 0,
          error: null
        }),
        getToken: () => '',
        emitStatus: () => {},
        close: () => {}
      };

  // Augmented sender: events flow to both the Electron renderer and all
  // connected mobile WebSocket clients simultaneously.
  const sendToRenderer = (channel, data) => {
    baseSendToRenderer(channel, data);
    mobileServer.broadcast(channel, data);
  };

  const assemblyAiService = createAssemblyAiService({
    WebSocket,
    desktopCapturer,
    getAssemblyApiKey: () => appState?.assemblyAiApiKey || '',
    getSpeechModel: () => activeAssemblyAiSpeechModel,
    getGeminiService: () => geminiRuntime.getService(),
    sendToRenderer
  });

  const qaManager = createQaManager({
    app,
    screen,
    getAppEnvironment: () => appEnvironment,
    getInitialOpacity: () => (windowController ? windowController.getCurrentWindowOpacity() : 1),
    getInitialClickThrough: () => (windowController ? windowController.isClickThroughEnabled() : false),
    sendToMainWindow: sendToRenderer
  });

  windowController = createWindowController({
    app,
    screen,
    globalShortcut,
    createAssistantWindow,
    getAppEnvironment: () => appEnvironment,
    emitSttDebug: assemblyAiService.emitSttDebug,
    sendToRenderer,
    onTakeStealthScreenshot: async () => {
      if (screenshotManager) {
        await screenshotManager.takeStealthScreenshot();
      }
    },
    onToggleQaWindow: () => {
      qaManager.toggleQaWindow();
    },
    getSecondaryWindows: () => [qaManager?.getQaWindow()].filter(Boolean)
  });

  screenshotManager = createScreenshotManager({
    app,
    getMainWindow: () => windowController.getMainWindow(),
    getAppEnvironment: () => appEnvironment,
    sendToRenderer,
    onScreenshotCaptured: (entry) => ocrService.extractTextFromEntries([entry]).catch(() => {})
  });

  function loadPersistedAppState() {
    appState = loadAppState(app);

    const activeAiProvider = geminiRuntime.setActiveAiProvider(appState.aiProvider);
    const activeAiProviderOrder = geminiRuntime.setAiProviderOrder?.(appState.aiProviderOrder);
    const keyState = geminiRuntime.setKeys(
      normalizeGeminiApiKeys(appState?.geminiApiKey),
      appState.geminiApiKeyIndex
    );
    const activeGeminiModel = geminiRuntime.setActiveGeminiModel(appState.geminiModel);
    const activeOpenAiCompatibleApiKey = geminiRuntime.setActiveOpenAiCompatibleApiKey?.(appState.openaiCompatibleApiKey) || '';
    const activeOpenAiCompatibleBaseUrl = geminiRuntime.setActiveOpenAiCompatibleBaseUrl?.(appState.openaiCompatibleBaseUrl) || '';
    const activeOpenAiCompatibleModel = geminiRuntime.setActiveOpenAiCompatibleModel?.(appState.openaiCompatibleModel) || '';
    const activeAntigravityModel = geminiRuntime.setActiveAntigravityModel?.(appState.antigravityModel);
    const activeOpenCodeModel = geminiRuntime.setActiveOpenCodeModel?.(appState.opencodeModel);
    const activeOllamaBaseUrl = geminiRuntime.setActiveOllamaBaseUrl(appState.ollamaBaseUrl);
    const activeOllamaModel = geminiRuntime.setActiveOllamaModel(appState.ollamaModel);
    const activeCliAgentType = geminiRuntime.setActiveCliAgentType?.(appState.cliAgentType) || 'codex';
    const activeCliAgentCmd = geminiRuntime.setActiveCliAgentCmd?.(appState.cliAgentCmd) || '';
    activeAssemblyAiSpeechModel = resolveAssemblyAiSpeechModel(appState.assemblyAiSpeechModel);
    const activeProgrammingLanguage = geminiRuntime.setActiveProgrammingLanguage(appState.programmingLanguage);
    const activeWindowOpacityLevel = windowController.setWindowOpacityLevel(appState.windowOpacityLevel);

    if (
      appState.aiProvider !== activeAiProvider ||
      JSON.stringify(appState.aiProviderOrder || null) !== JSON.stringify(activeAiProviderOrder || null) ||
      appState.geminiApiKeyIndex !== keyState.activeApiKeyIndex ||
      appState.geminiModel !== activeGeminiModel ||
      (appState.openaiCompatibleApiKey || '') !== activeOpenAiCompatibleApiKey ||
      appState.openaiCompatibleBaseUrl !== activeOpenAiCompatibleBaseUrl ||
      appState.openaiCompatibleModel !== activeOpenAiCompatibleModel ||
      appState.antigravityModel !== activeAntigravityModel ||
      appState.opencodeModel !== activeOpenCodeModel ||
      appState.ollamaBaseUrl !== activeOllamaBaseUrl ||
      appState.ollamaModel !== activeOllamaModel ||
      appState.cliAgentType !== activeCliAgentType ||
      appState.cliAgentCmd !== activeCliAgentCmd ||
      appState.assemblyAiSpeechModel !== activeAssemblyAiSpeechModel ||
      appState.programmingLanguage !== activeProgrammingLanguage ||
      appState.windowOpacityLevel !== activeWindowOpacityLevel
    ) {
      appState = saveAppState(app, {
        aiProvider: activeAiProvider,
        aiProviderOrder: activeAiProviderOrder,
        geminiApiKeyIndex: keyState.activeApiKeyIndex,
        geminiModel: activeGeminiModel,
        openaiCompatibleApiKey: activeOpenAiCompatibleApiKey,
        openaiCompatibleBaseUrl: activeOpenAiCompatibleBaseUrl,
        openaiCompatibleModel: activeOpenAiCompatibleModel,
        antigravityModel: activeAntigravityModel,
        opencodeModel: activeOpenCodeModel,
        ollamaBaseUrl: activeOllamaBaseUrl,
        ollamaModel: activeOllamaModel,
        cliAgentType: activeCliAgentType,
        cliAgentCmd: activeCliAgentCmd,
        assemblyAiSpeechModel: activeAssemblyAiSpeechModel,
        programmingLanguage: activeProgrammingLanguage,
        windowOpacityLevel: activeWindowOpacityLevel
      });
    }

    console.log('Loaded app state from:', getAppStatePath(app));
    console.log('Restored AI provider from app state:', activeAiProvider);
    console.log(`Restored Gemini API key index from app state: ${keyState.activeApiKeyIndex + 1}/${keyState.geminiApiKeys.length}`);
    console.log('Restored Gemini model from app state:', activeGeminiModel);
    console.log('Restored Ollama config from app state:', activeOllamaModel, 'at', activeOllamaBaseUrl);
    console.log('Restored AssemblyAI speech model from app state:', activeAssemblyAiSpeechModel);
    console.log('Restored programming language from app state:', activeProgrammingLanguage);
    console.log(`Restored window opacity level from app state: ${activeWindowOpacityLevel}/10`);
  }

  function cleanupTransientResources() {
    qaManager.closeQaWindow();
    assemblyAiService.dispose();
    screenshotManager.cleanupTransientResources();
    ocrService.dispose().catch((error) => {
      console.error('Failed to dispose OCR worker:', error);
    });
    windowController.unregisterShortcuts();
    mobileServer.close();
  }

  function quitApplication() {
    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;

    cleanupTransientResources();
    windowController.destroyWindow();

    setTimeout(() => {
      app.exit(0);
    }, 50);
  }

  secureIpc.handle('mobile-server-get-status', () => mobileServer.getStatus());
  secureIpc.handle('license-get-status', () => license.getStatus());
  secureIpc.handle('license-refresh', () => license.refreshRemote());
  secureIpc.handle('license-start-gate', () => license.startGate());
  secureIpc.handle('license-redeem', (_event, code) => license.redeem(code));

  qaManager.registerIpc(secureIpc);
  qaManager.ensureQaWindowCreated();

  secureIpc.handle('run-system-readiness-checks', async () => {
    return runAllReadinessChecks(app, appState);
  });

  secureIpc.handle('run-privacy-audit', async () => {
    let safeStorageAvailable = false;
    try {
      const { safeStorage } = require('electron');
      safeStorageAvailable = Boolean(safeStorage?.isEncryptionAvailable?.());
    } catch (_) {}

    const report = await runPrivacyAudit({
      appEnvironment: appEnvironment || {},
      appState: appState || {},
      mobileServerStatus: mobileServer.getStatus(),
      pointerMode: windowController?.getPointerMode?.() || 'stealth',
      safeStorageAvailable
    });
    sessionTelemetry.recordEvent('privacyAudits');
    sessionTelemetry.setLastPrivacyAudit(report);
    return report;
  });

  secureIpc.handle('get-session-telemetry', () => sessionTelemetry.getSnapshot());

  secureIpc.handle('mark-system-checks-completed', () => {
    appState = saveAppState(app, { hasCompletedInitialChecks: true });
    return { success: true };
  });

  registerAssistantIpc({
    ipcMain: licensedIpc,
    screenshotManager,
    ocrService,
    windowController,
    geminiRuntime,
    assemblyAiService,
    sendToRenderer,
    quitApplication,
    getAppState: () => appState,
    qaManager
  });

  registerAssemblyAiIpc({
    ipcMain: licensedIpc,
    assemblyAiService
  });

  registerSettingsIpc({
    ipcMain: secureIpc,
    app,
    getAppEnvironment: () => appEnvironment,
    setAppEnvironment: (nextEnvironment) => {
      appEnvironment = nextEnvironment;
    },
    getAppState: () => appState,
    setAppState: (nextAppState) => {
      appState = nextAppState;
    },
    getAppStatePath,
    saveApplicationEnvironment,
    saveAppState,
    geminiRuntime,
    windowController,
    getAssemblyAiSpeechModel: () => activeAssemblyAiSpeechModel,
    setAssemblyAiSpeechModel: (nextModel) => {
      activeAssemblyAiSpeechModel = resolveAssemblyAiSpeechModel(nextModel, activeAssemblyAiSpeechModel);
      return activeAssemblyAiSpeechModel;
    },
    keyboardShortcuts,
    assemblyAiSpeechModels,
    defaultAssemblyAiSpeechModel,
    sendToRenderer
  });

  app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder');
  app.commandLine.appendSwitch('enable-media-stream');

  // Lightweight resource & low-footprint flags:
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-domain-reliability');
  app.commandLine.appendSwitch('disable-breakpad');
  app.commandLine.appendSwitch('disable-sync');
  app.commandLine.appendSwitch('disable-speech-api');

  app.whenReady().then(() => {
    try {
      appEnvironment = loadApplicationEnvironment(app);
    } catch (error) {
      console.error('Failed to load application environment:', error);
      dialog.showErrorBox('Configuration Error', error.message);
      app.exit(1);
      return;
    }

    loadPersistedAppState();
    screenshotManager.cleanupTransientResources();
    license.refreshRemote().catch(() => {});

    logStartupConfiguration({
      appEnvironment,
      appState,
      geminiModels: geminiRuntime.getGeminiModels(),
      defaultGeminiModel: geminiRuntime.getDefaultGeminiModel(),
      assemblyAiSpeechModels,
      defaultAssemblyAiSpeechModel,
      programmingLanguages: geminiRuntime.getProgrammingLanguages(),
      defaultProgrammingLanguage: geminiRuntime.getDefaultProgrammingLanguage()
    });

    geminiRuntime.setActiveKeyIndexChangeHandler((nextIndex) => {
      if (!appState || appState.geminiApiKeyIndex === nextIndex) {
        return;
      }

      appState = saveAppState(app, { geminiApiKeyIndex: nextIndex });
      console.log(`Persisted Gemini API key index: ${nextIndex + 1}/${geminiRuntime.getApiKeys().length}`);
    });

    const activeProvider = geminiRuntime.getActiveAiProvider();
    if (activeProvider === 'ollama') {
      geminiRuntime.initializeOllamaService(
        geminiRuntime.getActiveOllamaBaseUrl(),
        geminiRuntime.getActiveOllamaModel(),
        geminiRuntime.getActiveProgrammingLanguage()
      );
    } else if (activeProvider === 'antigravity') {
      geminiRuntime.initializeAntigravityService(
        geminiRuntime.getActiveProgrammingLanguage(),
        geminiRuntime.getActiveAntigravityModel?.()
      );
    } else if (activeProvider === 'opencode') {
      geminiRuntime.initializeOpenCodeService(
        geminiRuntime.getActiveProgrammingLanguage(),
        geminiRuntime.getActiveOpenCodeModel?.()
      );
    } else if (activeProvider === 'codex' || activeProvider === 'claude-code') {
      geminiRuntime.initializeCliAgentService(
        geminiRuntime.getActiveCliAgentType() || activeProvider,
        geminiRuntime.getActiveCliAgentCmd(),
        geminiRuntime.getActiveProgrammingLanguage()
      );
    } else {
      geminiRuntime.initializeGeminiService(
        geminiRuntime.getActiveApiKey(),
        geminiRuntime.getActiveGeminiModel(),
        geminiRuntime.getActiveProgrammingLanguage()
      );
    }

    const launchHidden = startupOptions.startHidden || appEnvironment.startHidden;
    console.log('App is ready, creating window...');
    console.log(`Startup mode: ${launchHidden ? 'hidden' : 'visible'}`);
    windowController.createWindow({ launchHidden });
    windowController.registerShortcuts();

    if (!launchHidden) {
      windowController.markVisible();
    }

    if (appState?.windowOpacityLevel == null) {
      windowController.setWindowOpacityLevel(DEFAULT_WINDOW_OPACITY_LEVEL);
    }

    console.log(`Window setup complete (${launchHidden ? 'hidden launch' : 'visible launch'})`);

    // Background Antigravity model discovery (non-blocking)
    geminiRuntime.refreshAntigravityModels?.().then((agRes) => {
      if (agRes?.activeModel && appState && agRes.activeModel !== appState.antigravityModel) {
        appState = saveAppState(app, { antigravityModel: agRes.activeModel });
      }
    }).catch((err) => {
      console.warn('[Startup] Antigravity model discovery notice:', err.message);
    });
  });

  app.on('window-all-closed', () => {
    // Keep running in background for stealth operation
  });

  app.on('activate', () => {
    if (!windowController.hasWindow()) {
      windowController.createWindow();
      windowController.markVisible();
    }
  });

  app.on('will-quit', () => {
    if (appState?.wipeHistoryOnExit) {
      qaManager.wipeHistory();
    }
    cleanupTransientResources();
  });

  app.on('web-contents-created', (_event, contents) => {
    if (typeof contents.setWindowOpenHandler === 'function') {
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    }

    contents.on('new-window', (event) => {
      event.preventDefault();
    });

    contents.on('will-navigate', (event, navigationUrl) => {
      const mainWindow = windowController.getMainWindow();
      if (!mainWindow || mainWindow.isDestroyed()) {
        return;
      }

      if (navigationUrl !== mainWindow.webContents.getURL()) {
        event.preventDefault();
      }
    });
  });
}

module.exports = {
  startApplication
};
