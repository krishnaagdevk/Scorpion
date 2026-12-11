const fs = require('fs');
const path = require('path');

const APP_STATE_DIR_NAME = 'cache';
const APP_STATE_FILE_NAME = 'app-state.json';
const ENCRYPTED_SECRET_PREFIX = 'enc:v1:';
const SECRET_STATE_KEYS = ['geminiApiKey', 'assemblyAiApiKey', 'openaiCompatibleApiKey'];
// Personal text (resume etc.): encrypted when the OS keychain is available, but
// never dropped when it is not - losing a user's resume would be worse than plaintext.
const PRIVATE_TEXT_KEYS = ['candidateResume', 'jobDescription', 'companyInfo', 'projectDetails'];

function resolveSafeStorage(safeStorageOverride) {
  if (safeStorageOverride) {
    return safeStorageOverride;
  }

  try {
    return require('electron')?.safeStorage || null;
  } catch (_) {
    return null;
  }
}

function canUseSafeStorage(storage) {
  try {
    return Boolean(
      storage &&
      typeof storage.isEncryptionAvailable === 'function' &&
      storage.isEncryptionAvailable() &&
      typeof storage.encryptString === 'function' &&
      typeof storage.decryptString === 'function'
    );
  } catch (_) {
    return false;
  }
}

function encryptStateSecrets(state, safeStorageOverride) {
  const storage = resolveSafeStorage(safeStorageOverride);
  const canEncrypt = canUseSafeStorage(storage);
  const allowPlaintext = process.env.SCORPION_ALLOW_PLAINTEXT_SECRETS === 'true';

  const nextState = { ...state };
  for (const key of SECRET_STATE_KEYS) {
    const rawValue = nextState[key];
    if (typeof rawValue === 'string' && rawValue.trim() && !rawValue.startsWith(ENCRYPTED_SECRET_PREFIX)) {
      if (canEncrypt) {
        const encryptedBuffer = storage.encryptString(rawValue);
        nextState[key] = `${ENCRYPTED_SECRET_PREFIX}${encryptedBuffer.toString('base64')}`;
      } else if (!allowPlaintext) {
        // Avoid persisting plaintext API keys to disk when OS keychain encryption is unavailable.
        nextState[key] = null;
      }
    }
  }
  if (canEncrypt) {
    for (const key of PRIVATE_TEXT_KEYS) {
      const rawValue = nextState[key];
      if (typeof rawValue === 'string' && rawValue.trim() && !rawValue.startsWith(ENCRYPTED_SECRET_PREFIX)) {
        nextState[key] = `${ENCRYPTED_SECRET_PREFIX}${storage.encryptString(rawValue).toString('base64')}`;
      }
    }
  }
  return nextState;
}

function decryptStateSecrets(state, safeStorageOverride) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return state;
  }

  const storage = resolveSafeStorage(safeStorageOverride);
  const canDecrypt = canUseSafeStorage(storage);
  const nextState = { ...state };

  for (const key of [...SECRET_STATE_KEYS, ...PRIVATE_TEXT_KEYS]) {
    const rawValue = nextState[key];
    if (typeof rawValue === 'string' && rawValue.startsWith(ENCRYPTED_SECRET_PREFIX)) {
      if (!canDecrypt) {
        nextState[key] = null;
        continue;
      }

      try {
        const encoded = rawValue.slice(ENCRYPTED_SECRET_PREFIX.length);
        nextState[key] = storage.decryptString(Buffer.from(encoded, 'base64'));
      } catch (err) {
        console.error(`Failed to decrypt ${key}:`, err.message);
        nextState[key] = null;
      }
    }
  }

  return nextState;
}

function getDefaultAppState() {
  return {
    aiProvider: 'antigravity',
    aiProviderOrder: null,
    antigravityModel: null,
    opencodeModel: null,
    geminiApiKey: null,
    assemblyAiApiKey: null,
    geminiApiKeyIndex: 0,
    geminiModel: null,
    openaiCompatibleApiKey: null,
    openaiCompatibleBaseUrl: null,
    openaiCompatibleModel: null,
    ollamaBaseUrl: null,
    ollamaModel: null,
    cliAgentType: null,
    cliAgentCmd: null,
    assemblyAiSpeechModel: null,
    programmingLanguage: null,
    windowOpacityLevel: 10,
    themePreference: null,
    candidateResume: '',
    jobDescription: '',
    companyInfo: '',
    projectDetails: '',
    autoCopilotEnabled: true,
    oaModeEnabled: false,
    wipeHistoryOnExit: true,
    hasCompletedInitialChecks: false
  };
}

function sanitizeAppState(state) {
  const nextState = getDefaultAppState();

  if (state && typeof state === 'object' && !Array.isArray(state)) {
    const aiProvider = String(state.aiProvider ?? '').trim().toLowerCase();
    const VALID_AI_PROVIDERS = ['gemini', 'openai-compatible', 'ollama', 'antigravity', 'opencode', 'codex', 'claude-code'];
    if (VALID_AI_PROVIDERS.includes(aiProvider)) {
      nextState.aiProvider = aiProvider;
    }

    if (Array.isArray(state.aiProviderOrder)) {
      const seenOrder = new Set();
      const cleanedOrder = [];
      for (const entry of state.aiProviderOrder) {
        const id = String(entry ?? '').trim().toLowerCase();
        if (VALID_AI_PROVIDERS.includes(id) && !seenOrder.has(id)) {
          seenOrder.add(id);
          cleanedOrder.push(id);
        }
      }
      if (cleanedOrder.length > 0) {
        nextState.aiProviderOrder = cleanedOrder;
      }
    }

    if (typeof state.geminiApiKey === 'string') {
      const geminiApiKey = state.geminiApiKey.trim();
      nextState.geminiApiKey = geminiApiKey || null;
    }

    if (typeof state.assemblyAiApiKey === 'string') {
      const assemblyAiApiKey = state.assemblyAiApiKey.trim();
      nextState.assemblyAiApiKey = assemblyAiApiKey || null;
    }

    const geminiApiKeyIndex = Number.parseInt(String(state.geminiApiKeyIndex ?? ''), 10);
    if (Number.isFinite(geminiApiKeyIndex) && geminiApiKeyIndex >= 0) {
      nextState.geminiApiKeyIndex = geminiApiKeyIndex;
    }

    if (typeof state.geminiModel === 'string' && state.geminiModel.trim()) {
      nextState.geminiModel = state.geminiModel.trim();
    }

    if (typeof state.antigravityModel === 'string' && state.antigravityModel.trim()) {
      nextState.antigravityModel = state.antigravityModel.trim();
    }

    if (typeof state.opencodeModel === 'string' && state.opencodeModel.trim()) {
      nextState.opencodeModel = state.opencodeModel.trim();
    }

    if (typeof state.openaiCompatibleApiKey === 'string') {
      nextState.openaiCompatibleApiKey = state.openaiCompatibleApiKey.trim() || null;
    }

    if (typeof state.openaiCompatibleBaseUrl === 'string' && state.openaiCompatibleBaseUrl.trim()) {
      nextState.openaiCompatibleBaseUrl = state.openaiCompatibleBaseUrl.trim();
    }

    if (typeof state.openaiCompatibleModel === 'string' && state.openaiCompatibleModel.trim()) {
      nextState.openaiCompatibleModel = state.openaiCompatibleModel.trim();
    }

    if (typeof state.ollamaBaseUrl === 'string' && state.ollamaBaseUrl.trim()) {
      nextState.ollamaBaseUrl = state.ollamaBaseUrl.trim();
    }

    if (typeof state.ollamaModel === 'string' && state.ollamaModel.trim()) {
      nextState.ollamaModel = state.ollamaModel.trim();
    }

    if (typeof state.cliAgentType === 'string' && state.cliAgentType.trim()) {
      nextState.cliAgentType = state.cliAgentType.trim();
    }

    if (typeof state.cliAgentCmd === 'string') {
      nextState.cliAgentCmd = state.cliAgentCmd.trim() || null;
    }

    if (typeof state.assemblyAiSpeechModel === 'string' && state.assemblyAiSpeechModel.trim()) {
      nextState.assemblyAiSpeechModel = state.assemblyAiSpeechModel.trim();
    }

    if (typeof state.programmingLanguage === 'string' && state.programmingLanguage.trim()) {
      nextState.programmingLanguage = state.programmingLanguage.trim();
    }

    const windowOpacityLevel = Number.parseInt(String(state.windowOpacityLevel ?? ''), 10);
    if (Number.isFinite(windowOpacityLevel)) {
      nextState.windowOpacityLevel = Math.min(Math.max(windowOpacityLevel, 1), 10);
    }

    const themePreference = String(state.themePreference ?? '').trim().toLowerCase();
    if (themePreference === 'dark' || themePreference === 'light') {
      nextState.themePreference = themePreference;
    }

    if (typeof state.candidateResume === 'string') {
      nextState.candidateResume = state.candidateResume.trim();
    }

    if (typeof state.jobDescription === 'string') {
      nextState.jobDescription = state.jobDescription.trim();
    }

    if (typeof state.companyInfo === 'string') {
      nextState.companyInfo = state.companyInfo.trim();
    }

    if (typeof state.projectDetails === 'string') {
      nextState.projectDetails = state.projectDetails.trim();
    }

    if (typeof state.autoCopilotEnabled === 'boolean') {
      nextState.autoCopilotEnabled = state.autoCopilotEnabled;
    }

    if (typeof state.oaModeEnabled === 'boolean') {
      nextState.oaModeEnabled = state.oaModeEnabled;
    }

    if (typeof state.wipeHistoryOnExit === 'boolean') {
      nextState.wipeHistoryOnExit = state.wipeHistoryOnExit;
    }

    if (typeof state.hasCompletedInitialChecks === 'boolean') {
      nextState.hasCompletedInitialChecks = state.hasCompletedInitialChecks;
    }
  }

  return nextState;
}

function getAppStateBaseDir(app) {
  // Dev: project root next to package.json so devs can inspect state easily.
  if (app && !app.isPackaged) {
    return path.join(__dirname, '..', '..', '..');
  }

  // Packaged: userData (e.g. %APPDATA%/<productName> on Windows). Critical for
  // portable builds — the EXE extracts to a temp dir each launch, so writing
  // beside the EXE means state is wiped every run.
  if (app) {
    return app.getPath('userData');
  }

  return path.join(__dirname, '..', '..', '..');
}

function getAppStateDir(app) {
  return path.join(getAppStateBaseDir(app), APP_STATE_DIR_NAME);
}

function getAppStatePath(app) {
  return path.join(getAppStateDir(app), APP_STATE_FILE_NAME);
}

function ensureAppStateDir(app) {
  fs.mkdirSync(getAppStateDir(app), { recursive: true, mode: 0o700 });
}

function writeAppStateFile(app, state, options = {}) {
  ensureAppStateDir(app);
  const persistedState = encryptStateSecrets(state, options.safeStorage);
  fs.writeFileSync(
    getAppStatePath(app),
    `${JSON.stringify(persistedState, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 }
  );
}

function loadAppState(app, options = {}) {
  const appStatePath = getAppStatePath(app);

  try {
    ensureAppStateDir(app);

    if (!fs.existsSync(appStatePath)) {
      const defaultState = getDefaultAppState();
      writeAppStateFile(app, defaultState, options);
      return defaultState;
    }

    const fileContent = fs.readFileSync(appStatePath, 'utf8');
    const parsedState = decryptStateSecrets(JSON.parse(fileContent), options.safeStorage);
    const sanitizedState = sanitizeAppState(parsedState);
    writeAppStateFile(app, sanitizedState, options);
    return sanitizedState;
  } catch (error) {
    console.error('Failed to load app state:', error);
    return getDefaultAppState();
  }
}

function saveAppState(app, partialState = {}, options = {}) {
  ensureAppStateDir(app);

  const currentState = loadAppState(app, options);
  const nextState = sanitizeAppState({
    ...currentState,
    ...partialState
  });

  writeAppStateFile(app, nextState, options);

  return nextState;
}

module.exports = {
  getDefaultAppState,
  getAppStatePath,
  loadAppState,
  saveAppState,
  sanitizeAppState
};
