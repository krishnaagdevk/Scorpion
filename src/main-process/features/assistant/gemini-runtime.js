const GeminiService = require('../../../services/ai/gemini-service');
const { validateBaseUrlOrDefault } = require('../../../services/ai/url-policy');
const OpenAiCompatibleService = require('../../../services/ai/openai-compatible-service');
const OllamaService = require('../../../services/ai/ollama-service');
const AntigravityService = require('../../../services/ai/antigravity-service');
const { fetchAntigravityModels, isAntigravityInstalled } = require('../../../services/ai/antigravity-service');
const OpenCodeService = require('../../../services/ai/opencode-service');
const { fetchOpenCodeModels } = require('../../../services/ai/opencode-service');
const { isOpenCodeInstalled } = require('../../../services/ai/opencode-installer');
const CliAgentService = require('../../../services/ai/cli-agent-service');
const { isCliAgentInstalled } = require('../../../services/ai/cli-agent-service');
const {
  resolveAiProvider,
  getAiProviders,
  getDefaultAiProvider,
  getDefaultAiProviderOrder,
  resolveAiProviderOrder,
  getDefaultOpenAiCompatibleBaseUrl,
  getDefaultOpenAiCompatibleModel,
  getDefaultOllamaBaseUrl,
  getDefaultOllamaModel,
  resolveGeminiModel,
  resolveProgrammingLanguage,
  getGeminiModels,
  getDefaultGeminiModel,
  getProgrammingLanguages,
  getDefaultProgrammingLanguage,
  getCliAgentTypes,
  getDefaultCliAgentType,
  getAntigravityModelEntries,
  getAntigravityModels,
  getDefaultAntigravityModel,
  resolveAntigravityModel,
  getOpenCodeModelEntries,
  getOpenCodeModels,
  getFreeOpenCodeModels,
  getDefaultOpenCodeModel,
  resolveOpenCodeModel
} = require('../../../config');

const GEMINI_ALL_KEYS_UNAVAILABLE_ERROR_CODE = 'GEMINI_ALL_KEYS_UNAVAILABLE';
const PROVIDER_COOLDOWN_MS = 30_000;
const PROVIDER_COOLDOWN_MAX_MS = 5 * 60_000;

function normalizeGeminiApiKeys(keys) {
  const sourceValues = Array.isArray(keys)
    ? keys
    : String(keys ?? '').split(',');
  const seen = new Set();
  const nextKeys = [];

  for (const rawValue of sourceValues) {
    const key = String(rawValue || '').trim();
    if (!key || seen.has(key)) {
      continue;
    }

    seen.add(key);
    nextKeys.push(key);
  }

  return nextKeys;
}

function buildUniqueCandidateList(primary, list = []) {
  const seen = new Set();
  const result = [];
  for (const item of [primary, ...(Array.isArray(list) ? list : [])]) {
    const normalized = String(item || '').trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function createGeminiRuntime(deps = {}) {
  const checkAntigravityInstalled = deps.isAntigravityInstalled || isAntigravityInstalled;
  const checkOpenCodeInstalled = deps.isOpenCodeInstalled || isOpenCodeInstalled;
  const checkCliAgentInstalled = deps.isCliAgentInstalled || isCliAgentInstalled;
  const checkOllamaReachable = deps.isOllamaReachable || (async (baseUrl) => {
    try {
      const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch (_) {
      return false;
    }
  });
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const providerHealth = new Map();
  const providerQueues = new Map();
  const activeAbortControllers = new Set();

  function enqueueProviderTask(provider, task) {
    const previous = providerQueues.get(provider) || Promise.resolve();
    const run = previous.then(() => task(), () => task());
    const tail = run.catch(() => {});
    providerQueues.set(provider, tail);
    tail.finally(() => {
      if (providerQueues.get(provider) === tail) {
        providerQueues.delete(provider);
      }
    });
    return run;
  }

  function cancelActiveRequests() {
    for (const controller of [...activeAbortControllers]) {
      try {
        controller.abort();
      } catch (_) {}
    }
    activeAbortControllers.clear();
    antigravityService?.cancelActiveRequest?.();
    opencodeService?.cancelActiveRequest?.();
    cliAgentService?.cancelActiveRequest?.();
  }

  function isCoolingDown(provider) {
    const health = providerHealth.get(provider);
    return Boolean(health && health.cooldownUntil > now());
  }

  function markProviderSuccess(provider) {
    providerHealth.delete(provider);
  }

  function markProviderFailure(provider, error) {
    const failures = (providerHealth.get(provider)?.failures || 0) + 1;
    providerHealth.set(provider, {
      failures,
      lastError: String(error?.message || error).slice(0, 200),
      lastFailureAt: now(),
      // ponytail: linear backoff capped at 5 min, no per-error-class tuning
      cooldownUntil: now() + Math.min(PROVIDER_COOLDOWN_MS * failures, PROVIDER_COOLDOWN_MAX_MS)
    });
  }

  function getProviderHealth() {
    const snapshot = {};
    for (const [provider, health] of providerHealth) {
      snapshot[provider] = { ...health, coolingDown: health.cooldownUntil > now() };
    }
    return snapshot;
  }

  let geminiService = null;
  let openaiCompatibleService = null;
  let ollamaService = null;
  let antigravityService = null;
  let opencodeService = null;
  let cliAgentService = null;
  let activeAiProvider = getDefaultAiProvider();
  let aiProviderOrder = getDefaultAiProviderOrder();
  let activeGeminiModel = getDefaultGeminiModel();
  let activeOpenAiCompatibleApiKey = '';
  let activeOpenAiCompatibleBaseUrl = getDefaultOpenAiCompatibleBaseUrl();
  let activeOpenAiCompatibleModel = getDefaultOpenAiCompatibleModel();
  let activeAntigravityModel = getDefaultAntigravityModel();
  let activeOpenCodeModel = getDefaultOpenCodeModel();
  let activeProgrammingLanguage = getDefaultProgrammingLanguage();
  let activeOllamaBaseUrl = getDefaultOllamaBaseUrl();
  let activeOllamaModel = getDefaultOllamaModel();
  let activeCliAgentType = getDefaultCliAgentType();
  let activeCliAgentCmd = '';
  let geminiApiKeys = [];
  let activeApiKeyIndex = 0;
  let activeKeyIndexChangeHandler = null;

  function notifyActiveKeyIndexChanged(index) {
    if (typeof activeKeyIndexChangeHandler !== 'function') {
      return;
    }

    try {
      activeKeyIndexChangeHandler(index);
    } catch (error) {
      console.error('Failed to persist active Gemini API key index:', error);
    }
  }

  function normalizeKeyIndex(index) {
    if (geminiApiKeys.length === 0) {
      return 0;
    }

    const parsedIndex = Number.parseInt(String(index ?? ''), 10);
    const safeIndex = Number.isFinite(parsedIndex) ? parsedIndex : 0;
    const maxIndex = geminiApiKeys.length - 1;

    return Math.min(Math.max(safeIndex, 0), maxIndex);
  }

  function setActiveApiKeyIndex(index, options = {}) {
    const nextIndex = normalizeKeyIndex(index);
    const shouldNotify = options.notify !== false;
    const changed = nextIndex !== activeApiKeyIndex;
    activeApiKeyIndex = nextIndex;

    if (changed && shouldNotify) {
      notifyActiveKeyIndexChanged(activeApiKeyIndex);
    }

    return activeApiKeyIndex;
  }

  function getActiveApiKey() {
    if (geminiApiKeys.length === 0) {
      return '';
    }

    return geminiApiKeys[activeApiKeyIndex] || '';
  }

  function hasApiKeys() {
    return geminiApiKeys.length > 0;
  }

  function initializeGeminiService(
    apiKey = getActiveApiKey(),
    modelName = activeGeminiModel,
    programmingLanguage = activeProgrammingLanguage
  ) {
    activeGeminiModel = resolveGeminiModel(modelName);
    activeProgrammingLanguage = resolveProgrammingLanguage(programmingLanguage);

    try {
      if (!apiKey) {
        console.error('Gemini API key not configured in app settings');
        geminiService = null;
        return null;
      }

      console.log(
        'Initializing Gemini AI Service with model and language:',
        activeGeminiModel,
        activeProgrammingLanguage
      );

      if (geminiService) {
        geminiService.updateConfiguration({
          apiKey,
          modelName: activeGeminiModel,
          programmingLanguage: activeProgrammingLanguage
        });
      } else {
        geminiService = new GeminiService(apiKey, {
          modelName: activeGeminiModel,
          programmingLanguage: activeProgrammingLanguage
        });
      }

      console.log('Gemini AI Service initialized successfully');
      return geminiService;
    } catch (error) {
      geminiService = null;
      console.error('Failed to initialize Gemini AI Service:', error);
      return null;
    }
  }

  function setKeys(apiKeys, preferredIndex = 0) {
    geminiApiKeys = normalizeGeminiApiKeys(apiKeys);

    if (!hasApiKeys()) {
      setActiveApiKeyIndex(0);
      geminiService = null;
      return {
        geminiApiKeys: [],
        activeApiKeyIndex: 0,
        activeApiKey: ''
      };
    }

    setActiveApiKeyIndex(preferredIndex);

    return {
      geminiApiKeys: [...geminiApiKeys],
      activeApiKeyIndex,
      activeApiKey: getActiveApiKey()
    };
  }

  function getApiKeys() {
    return [...geminiApiKeys];
  }

  function switchToNextKey() {
    if (!hasApiKeys()) {
      return {
        switched: false,
        activeApiKeyIndex,
        activeApiKey: ''
      };
    }

    if (geminiApiKeys.length === 1) {
      return {
        switched: false,
        activeApiKeyIndex,
        activeApiKey: getActiveApiKey()
      };
    }

    const previousIndex = activeApiKeyIndex;
    const nextIndex = (activeApiKeyIndex + 1) % geminiApiKeys.length;
    setActiveApiKeyIndex(nextIndex);

    if (nextIndex === previousIndex) {
      return {
        switched: false,
        activeApiKeyIndex,
        activeApiKey: getActiveApiKey()
      };
    }

    initializeGeminiService(getActiveApiKey(), activeGeminiModel, activeProgrammingLanguage);

    return {
      switched: true,
      activeApiKeyIndex,
      activeApiKey: getActiveApiKey()
    };
  }

  function isSwitchEligibleError(error) {
    if (!error) {
      return false;
    }

    if (geminiService?.isQuotaExhaustedError?.(error)) {
      return true;
    }

    if (geminiService?.isAuthenticationError?.(error)) {
      return true;
    }

    const message = String(error?.message || '').toLowerCase();
    return (
      message.includes('quota exceeded') ||
      message.includes('api key not valid') ||
      message.includes('invalid api key') ||
      message.includes('permission denied') ||
      message.includes('401') ||
      message.includes('403') ||
      message.includes('unauthorized') ||
      message.includes('forbidden')
    );
  }

  function createAllKeysUnavailableError(cause) {
    const allKeysUnavailableError = new Error(
      'All configured Gemini API keys are currently unavailable due to quota or authentication errors.'
    );

    allKeysUnavailableError.code = GEMINI_ALL_KEYS_UNAVAILABLE_ERROR_CODE;
    allKeysUnavailableError.isAllKeysUnavailable = true;
    if (cause) {
      allKeysUnavailableError.cause = cause;
    }

    return allKeysUnavailableError;
  }

  function isAllKeysUnavailableError(error) {
    return Boolean(
      error && (
        error.code === GEMINI_ALL_KEYS_UNAVAILABLE_ERROR_CODE ||
        error.isAllKeysUnavailable === true
      )
    );
  }

  async function executeWithAntigravityFailover(operation) {
    const isTestRun = process.env.NODE_ENV === 'test' || process.execArgv.includes('--test') || process.argv.some((arg) => arg.endsWith('.test.js'));
    if (getAntigravityModels().length === 0 && !isTestRun) {
      await refreshAntigravityModels().catch(() => {});
    }

    const tierScore = (id) => {
      if (/-low$/i.test(id)) return 0;
      if (/flash/i.test(id) && !/-(high|xhigh)$/i.test(id)) return 1;
      if (/-medium$/i.test(id)) return 2;
      if (/-(high|xhigh)$/i.test(id)) return 4;
      return 3;
    };

    const orderedModels = [...getAntigravityModels()].sort((a, b) => tierScore(a) - tierScore(b));
    const warmDaemonModel = antigravityService?.daemonProcess && !antigravityService.daemonProcess.killed
      ? antigravityService.modelName
      : '';
    const primaryModel = activeAntigravityModel || warmDaemonModel;
    let candidates = buildUniqueCandidateList(primaryModel, orderedModels);
    if (candidates.length === 0) {
      candidates = [''];
    }

    let lastError = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const model = candidates[i];
      const canReuseExisting = Boolean(
        antigravityService &&
        (!model || antigravityService.modelName === model) &&
        antigravityService.programmingLanguage === activeProgrammingLanguage
      );
      const service = canReuseExisting
        ? antigravityService
        : initializeAntigravityService(activeProgrammingLanguage, model);
      if (!service) {
        lastError = new Error('Antigravity service not available. Install the agy CLI and ensure it is in PATH.');
        continue;
      }
      try {
        return await operation(service, {
          provider: 'antigravity',
          modelName: service.modelName || model,
          activeApiKeyIndex: 0,
          activeApiKey: '',
          attempt: i + 1,
          totalKeys: 0
        });
      } catch (error) {
        lastError = error;
        if (error?.message === 'AI request cancelled') {
          throw error;
        }
        console.warn(`[Router] Antigravity model "${model || 'default'}" failed (${error.message}). Trying next candidate...`);
      }
    }
    throw lastError || new Error('All Antigravity models failed.');
  }

  async function executeWithOpenCodeFailover(operation) {
    let candidates = buildUniqueCandidateList(activeOpenCodeModel, [
      ...getFreeOpenCodeModels(),
      ...getOpenCodeModels()
    ]);
    if (candidates.length === 0 && process.env.NODE_ENV !== 'test') {
      await refreshOpenCodeModels().catch(() => {});
      candidates = buildUniqueCandidateList(activeOpenCodeModel, [
        ...getFreeOpenCodeModels(),
        ...getOpenCodeModels()
      ]);
    }
    if (candidates.length === 0) {
      candidates = [''];
    }

    // Cap OpenCode model fallback attempts to 5 so we don't iterate hundreds of models on network outage
    const boundedCandidates = candidates.slice(0, 5);
    let lastError = null;
    for (let i = 0; i < boundedCandidates.length; i += 1) {
      const model = boundedCandidates[i];
      const service = initializeOpenCodeService(activeProgrammingLanguage, model);
      if (!service) {
        lastError = new Error('OpenCode service not available. Install the opencode CLI and ensure it is in PATH.');
        continue;
      }
      try {
        return await operation(service, {
          provider: 'opencode',
          modelName: model,
          activeApiKeyIndex: 0,
          activeApiKey: '',
          attempt: i + 1,
          totalKeys: 0
        });
      } catch (error) {
        lastError = error;
        console.warn(`[Router] OpenCode model "${model || 'default'}" failed (${error.message}). Trying next candidate...`);
      }
    }
    throw lastError || new Error('All OpenCode models failed.');
  }

  async function executeWithOllamaFailover(operation) {
    if (!ollamaService) {
      initializeOllamaService();
    }
    if (!ollamaService) {
      throw new Error('Ollama service not available. Check that Ollama is running.');
    }
    return await operation(ollamaService, {
      provider: 'ollama',
      modelName: activeOllamaModel,
      activeApiKeyIndex: 0,
      activeApiKey: '',
      attempt: 1,
      totalKeys: 0
    });
  }

  async function executeWithOpenAiCompatibleFailover(operation) {
    if (!activeOpenAiCompatibleBaseUrl || !activeOpenAiCompatibleModel) {
      throw new Error('OpenAI-Compatible base URL and model name are required.');
    }
    const service = initializeOpenAiCompatibleService(
      activeOpenAiCompatibleApiKey,
      activeOpenAiCompatibleBaseUrl,
      activeOpenAiCompatibleModel,
      activeProgrammingLanguage
    );
    if (!service) {
      throw new Error('OpenAI-Compatible service could not be initialized.');
    }
    return await operation(service, {
      provider: 'openai-compatible',
      modelName: activeOpenAiCompatibleModel,
      activeApiKeyIndex: 0,
      activeApiKey: activeOpenAiCompatibleApiKey,
      attempt: 1,
      totalKeys: 1
    });
  }

  async function executeWithCliAgentFailover(agentType, operation) {
    const service = initializeCliAgentService(agentType, activeCliAgentCmd, activeProgrammingLanguage);
    if (!service) {
      throw new Error(`CLI agent service (${agentType}) not available.`);
    }
    return await operation(service, {
      provider: agentType,
      modelName: agentType,
      activeApiKeyIndex: 0,
      activeApiKey: '',
      attempt: 1,
      totalKeys: 0
    });
  }

  async function executeWithGeminiFailover(operation) {
    if (!hasApiKeys()) {
      throw new Error('No Gemini API key configured. Add it in Settings.');
    }

    const candidateModels = buildUniqueCandidateList(activeGeminiModel, getGeminiModels());
    let lastError = null;

    for (const modelName of candidateModels) {
      const totalKeys = geminiApiKeys.length;
      const startIndex = activeApiKeyIndex;
      let attemptedKeys = 0;
      let lastSwitchEligibleError = null;

      while (attemptedKeys < totalKeys) {
        const activeApiKey = getActiveApiKey();
        if (!activeApiKey) {
          break;
        }

        if (!geminiService || geminiService.apiKey !== activeApiKey || geminiService.modelName !== modelName) {
          initializeGeminiService(activeApiKey, modelName, activeProgrammingLanguage);
        }

        try {
          return await operation(geminiService, {
            provider: 'gemini',
            modelName,
            activeApiKeyIndex,
            activeApiKey,
            attempt: attemptedKeys + 1,
            totalKeys
          });
        } catch (error) {
          lastError = error;
          if (isSwitchEligibleError(error)) {
            lastSwitchEligibleError = error;
            attemptedKeys += 1;

            if (attemptedKeys >= totalKeys) {
              if (activeApiKeyIndex !== startIndex) {
                setActiveApiKeyIndex(startIndex);
                initializeGeminiService(getActiveApiKey(), activeGeminiModel, activeProgrammingLanguage);
              }
              break;
            }

            switchToNextKey();
          } else {
            // Model-level or transient error: break key loop and try next Gemini model
            console.warn(`[Router] Gemini model "${modelName}" failed (${error.message}). Trying next Gemini model...`);
            break;
          }
        }
      }

      if (lastSwitchEligibleError && attemptedKeys >= totalKeys) {
        lastError = createAllKeysUnavailableError(lastSwitchEligibleError);
      }
    }

    throw lastError || createAllKeysUnavailableError(null);
  }

  async function isProviderConfiguredForFallback(provider) {
    if (provider === 'antigravity') {
      return Boolean(await checkAntigravityInstalled().catch(() => false));
    }
    if (provider === 'opencode') {
      return Boolean(await checkOpenCodeInstalled().catch(() => false));
    }
    if (provider === 'gemini') {
      return hasApiKeys();
    }
    if (provider === 'openai-compatible') {
      return Boolean(activeOpenAiCompatibleBaseUrl && activeOpenAiCompatibleModel && (activeOpenAiCompatibleApiKey || /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(activeOpenAiCompatibleBaseUrl)));
    }
    if (provider === 'ollama') {
      return Boolean(activeOllamaBaseUrl && activeOllamaModel) && await checkOllamaReachable(activeOllamaBaseUrl);
    }
    if (provider === 'codex' || provider === 'claude-code') {
      return Boolean(await checkCliAgentInstalled(provider).catch(() => false));
    }
    return false;
  }

  async function executeProviderByName(provider, operation) {
    if (provider === 'antigravity') return executeWithAntigravityFailover(operation);
    if (provider === 'opencode') return executeWithOpenCodeFailover(operation);
    if (provider === 'gemini') return executeWithGeminiFailover(operation);
    if (provider === 'openai-compatible') return executeWithOpenAiCompatibleFailover(operation);
    if (provider === 'ollama') return executeWithOllamaFailover(operation);
    if (provider === 'codex' || provider === 'claude-code') return executeWithCliAgentFailover(provider, operation);
    throw new Error(`Unsupported AI provider: ${provider}`);
  }

  async function executeWithKeyFailover(operation, options = {}) {
    if (typeof operation !== 'function') {
      throw new Error('AI failover operation must be a function.');
    }

    const controller = new AbortController();
    activeAbortControllers.add(controller);
    const externalSignal = options?.signal;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    try {
      // Providers that failed recently go last (never skipped), so a dead primary
      // stops costing a full timeout on every request.
      const order = [
        activeAiProvider,
        ...resolveAiProviderOrder(aiProviderOrder).filter((p) => p !== activeAiProvider)
      ];
      const attempts = [
        ...order.filter((p) => !isCoolingDown(p)),
        ...order.filter((p) => isCoolingDown(p))
      ];

      let primaryError = null;
      let firstError = null;
      for (const provider of attempts) {
        if (controller.signal.aborted) {
          throw new Error('AI request cancelled');
        }
        if (provider !== activeAiProvider && !(await isProviderConfiguredForFallback(provider))) {
          continue;
        }
        try {
          if (provider !== attempts[0]) {
            console.log(`[Router] Failing over to "${provider}"...`);
          }
          const result = await enqueueProviderTask(provider, () => executeProviderByName(provider, operation));
          markProviderSuccess(provider);
          return result;
        } catch (error) {
          if (error?.message === 'AI request cancelled' || controller.signal.aborted) {
            throw error;
          }
          markProviderFailure(provider, error);
          firstError = firstError || error;
          if (provider === activeAiProvider) {
            primaryError = error;
          }
          console.warn(`[Router] Provider "${provider}" failed (${error.message}).`);
        }
      }

      throw primaryError || firstError || new Error('No AI provider available.');
    } finally {
      activeAbortControllers.delete(controller);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  function initializeOpenAiCompatibleService(
    apiKey = activeOpenAiCompatibleApiKey,
    baseUrl = activeOpenAiCompatibleBaseUrl,
    modelName = activeOpenAiCompatibleModel,
    programmingLanguage = activeProgrammingLanguage
  ) {
    activeOpenAiCompatibleApiKey = String(apiKey || '').trim();
    activeOpenAiCompatibleBaseUrl = validateBaseUrlOrDefault(baseUrl, getDefaultOpenAiCompatibleBaseUrl(), 'OpenAI-compatible base URL');
    activeOpenAiCompatibleModel = String(modelName || getDefaultOpenAiCompatibleModel()).trim();
    activeProgrammingLanguage = resolveProgrammingLanguage(programmingLanguage);

    try {
      if (openaiCompatibleService) {
        openaiCompatibleService.updateConfiguration({
          apiKey: activeOpenAiCompatibleApiKey,
          baseUrl: activeOpenAiCompatibleBaseUrl,
          modelName: activeOpenAiCompatibleModel,
          programmingLanguage: activeProgrammingLanguage
        });
      } else {
        openaiCompatibleService = new OpenAiCompatibleService({
          apiKey: activeOpenAiCompatibleApiKey,
          baseUrl: activeOpenAiCompatibleBaseUrl,
          modelName: activeOpenAiCompatibleModel,
          programmingLanguage: activeProgrammingLanguage
        });
      }
      return openaiCompatibleService;
    } catch (error) {
      openaiCompatibleService = null;
      console.error('Failed to initialize OpenAI-Compatible Service:', error);
      return null;
    }
  }

  function initializeOllamaService(
    baseUrl = activeOllamaBaseUrl,
    modelName = activeOllamaModel,
    programmingLanguage = activeProgrammingLanguage
  ) {
    activeOllamaBaseUrl = validateBaseUrlOrDefault(baseUrl, getDefaultOllamaBaseUrl(), 'Ollama base URL');
    activeOllamaModel = String(modelName || getDefaultOllamaModel()).trim();
    activeProgrammingLanguage = resolveProgrammingLanguage(programmingLanguage);

    try {
      console.log(
        'Initializing Ollama AI Service with model and language:',
        activeOllamaModel,
        activeProgrammingLanguage
      );

      if (ollamaService) {
        ollamaService.updateConfiguration({
          baseUrl: activeOllamaBaseUrl,
          modelName: activeOllamaModel,
          programmingLanguage: activeProgrammingLanguage
        });
      } else {
        ollamaService = new OllamaService({
          baseUrl: activeOllamaBaseUrl,
          modelName: activeOllamaModel,
          programmingLanguage: activeProgrammingLanguage
        });
      }

      console.log('Ollama AI Service initialized successfully');
      return ollamaService;
    } catch (error) {
      ollamaService = null;
      console.error('Failed to initialize Ollama AI Service:', error);
      return null;
    }
  }

  function initializeAntigravityService(
    programmingLanguage = activeProgrammingLanguage,
    modelName = activeAntigravityModel
  ) {
    activeProgrammingLanguage = resolveProgrammingLanguage(programmingLanguage);
    activeAntigravityModel = resolveAntigravityModel(modelName);
    try {
      console.log(
        'Initializing Antigravity AI Service with model and language:',
        activeAntigravityModel,
        activeProgrammingLanguage
      );
      if (antigravityService) {
        antigravityService.updateConfiguration({
          programmingLanguage: activeProgrammingLanguage,
          modelName: activeAntigravityModel
        });
      } else {
        antigravityService = new AntigravityService({
          programmingLanguage: activeProgrammingLanguage,
          modelName: activeAntigravityModel
        });
      }
      console.log('Antigravity AI Service initialized successfully');
      return antigravityService;
    } catch (error) {
      antigravityService = null;
      console.error('Failed to initialize Antigravity AI Service:', error);
      return null;
    }
  }

  function initializeOpenCodeService(
    programmingLanguage = activeProgrammingLanguage,
    modelName = activeOpenCodeModel
  ) {
    activeProgrammingLanguage = resolveProgrammingLanguage(programmingLanguage);
    activeOpenCodeModel = resolveOpenCodeModel(modelName);
    try {
      console.log(
        'Initializing OpenCode AI Service with model and language:',
        activeOpenCodeModel || 'default',
        activeProgrammingLanguage
      );
      if (opencodeService) {
        opencodeService.updateConfiguration({
          programmingLanguage: activeProgrammingLanguage,
          modelName: activeOpenCodeModel
        });
      } else {
        opencodeService = new OpenCodeService({
          programmingLanguage: activeProgrammingLanguage,
          modelName: activeOpenCodeModel
        });
      }
      console.log('OpenCode AI Service initialized successfully');
      return opencodeService;
    } catch (error) {
      opencodeService = null;
      console.error('Failed to initialize OpenCode AI Service:', error);
      return null;
    }
  }

  async function refreshAntigravityModels() {
    const entries = await fetchAntigravityModels();
    if (entries.length > 0) {
      const resolved = resolveAntigravityModel(activeAntigravityModel);
      if (resolved && resolved !== activeAntigravityModel) {
        activeAntigravityModel = resolved;
        if (antigravityService) {
          antigravityService.updateConfiguration({ modelName: activeAntigravityModel });
        }
      }
    }
    return {
      models: getAntigravityModels(),
      entries: getAntigravityModelEntries(),
      defaultModel: getDefaultAntigravityModel(),
      activeModel: activeAntigravityModel
    };
  }

  async function refreshOpenCodeModels() {
    const { models, freeModels } = await fetchOpenCodeModels();
    if (models.length > 0) {
      const resolved = resolveOpenCodeModel(activeOpenCodeModel);
      if (resolved && resolved !== activeOpenCodeModel) {
        activeOpenCodeModel = resolved;
        if (opencodeService) {
          opencodeService.updateConfiguration({ modelName: activeOpenCodeModel });
        }
      }
    }
    return {
      models: getOpenCodeModels(),
      freeModels: getFreeOpenCodeModels(),
      entries: getOpenCodeModelEntries(),
      defaultModel: getDefaultOpenCodeModel(),
      activeModel: activeOpenCodeModel
    };
  }

  function initializeCliAgentService(
    agentType = activeCliAgentType,
    customCmd = activeCliAgentCmd,
    programmingLanguage = activeProgrammingLanguage
  ) {
    activeCliAgentType = agentType || getDefaultCliAgentType();
    activeCliAgentCmd = String(customCmd || '');
    activeProgrammingLanguage = resolveProgrammingLanguage(programmingLanguage);

    try {
      console.log(
        'Initializing CLI Agent Service:',
        activeCliAgentType,
        'cmd:',
        activeCliAgentCmd,
        'language:',
        activeProgrammingLanguage
      );

      if (cliAgentService) {
        cliAgentService.updateConfiguration({
          agentType: activeCliAgentType,
          customCmd: activeCliAgentCmd,
          programmingLanguage: activeProgrammingLanguage
        });
      } else {
        cliAgentService = new CliAgentService({
          agentType: activeCliAgentType,
          customCmd: activeCliAgentCmd,
          programmingLanguage: activeProgrammingLanguage
        });
      }

      console.log(`CLI Agent Service (${activeCliAgentType}) initialized successfully`);
      return cliAgentService;
    } catch (error) {
      cliAgentService = null;
      console.error('Failed to initialize CLI Agent Service:', error);
      return null;
    }
  }

  function initializeAiService() {
    if (activeAiProvider === 'openai-compatible') {
      return initializeOpenAiCompatibleService(
        activeOpenAiCompatibleApiKey,
        activeOpenAiCompatibleBaseUrl,
        activeOpenAiCompatibleModel,
        activeProgrammingLanguage
      );
    }
    if (activeAiProvider === 'ollama') {
      return initializeOllamaService(activeOllamaBaseUrl, activeOllamaModel, activeProgrammingLanguage);
    }
    if (activeAiProvider === 'antigravity') {
      return initializeAntigravityService(activeProgrammingLanguage, activeAntigravityModel);
    }
    if (activeAiProvider === 'opencode') {
      return initializeOpenCodeService(activeProgrammingLanguage, activeOpenCodeModel);
    }
    if (activeAiProvider === 'codex' || activeAiProvider === 'claude-code') {
      return initializeCliAgentService(activeAiProvider, activeCliAgentCmd, activeProgrammingLanguage);
    }
    return initializeGeminiService(getActiveApiKey(), activeGeminiModel, activeProgrammingLanguage);
  }

  function setActiveAiProvider(providerName) {
    activeAiProvider = resolveAiProvider(providerName);
    return activeAiProvider;
  }

  function getActiveAiProvider() {
    return activeAiProvider;
  }

  function setAiProviderOrder(order) {
    aiProviderOrder = resolveAiProviderOrder(order);
    return [...aiProviderOrder];
  }

  function getAiProviderOrder() {
    return [...aiProviderOrder];
  }

  function setActiveOpenAiCompatibleApiKey(apiKey) {
    activeOpenAiCompatibleApiKey = String(apiKey || '').trim();
    return activeOpenAiCompatibleApiKey;
  }

  function getActiveOpenAiCompatibleApiKey() {
    return activeOpenAiCompatibleApiKey;
  }

  function setActiveOpenAiCompatibleBaseUrl(baseUrl) {
    activeOpenAiCompatibleBaseUrl = String(baseUrl || getDefaultOpenAiCompatibleBaseUrl()).trim().replace(/\/+$/, '');
    return activeOpenAiCompatibleBaseUrl;
  }

  function getActiveOpenAiCompatibleBaseUrl() {
    return activeOpenAiCompatibleBaseUrl;
  }

  function setActiveOpenAiCompatibleModel(modelName) {
    activeOpenAiCompatibleModel = String(modelName || getDefaultOpenAiCompatibleModel()).trim();
    return activeOpenAiCompatibleModel;
  }

  function getActiveOpenAiCompatibleModel() {
    return activeOpenAiCompatibleModel;
  }

  function setActiveOllamaBaseUrl(baseUrl) {
    activeOllamaBaseUrl = String(baseUrl || getDefaultOllamaBaseUrl()).replace(/\/+$/, '');
    return activeOllamaBaseUrl;
  }

  function getActiveOllamaBaseUrl() {
    return activeOllamaBaseUrl;
  }

  function setActiveOllamaModel(modelName) {
    activeOllamaModel = String(modelName || getDefaultOllamaModel()).trim();
    return activeOllamaModel;
  }

  function getActiveOllamaModel() {
    return activeOllamaModel;
  }

  function getActiveCliAgentType() {
    return activeCliAgentType;
  }

  function setActiveCliAgentType(type) {
    activeCliAgentType = type || getDefaultCliAgentType();
    return activeCliAgentType;
  }

  function getActiveCliAgentCmd() {
    return activeCliAgentCmd;
  }

  function setActiveCliAgentCmd(cmd) {
    activeCliAgentCmd = String(cmd || '');
    return activeCliAgentCmd;
  }

  function getService() {
    if (activeAiProvider === 'openai-compatible') {
      return openaiCompatibleService;
    }
    if (activeAiProvider === 'ollama') {
      return ollamaService;
    }
    if (activeAiProvider === 'antigravity') {
      return antigravityService;
    }
    if (activeAiProvider === 'opencode') {
      return opencodeService;
    }
    if (activeAiProvider === 'codex' || activeAiProvider === 'claude-code') {
      return cliAgentService;
    }
    return geminiService;
  }

  function getActiveGeminiModel() {
    return activeGeminiModel;
  }

  function getActiveProgrammingLanguage() {
    return activeProgrammingLanguage;
  }

  function setActiveGeminiModel(modelName) {
    activeGeminiModel = resolveGeminiModel(modelName);
    return activeGeminiModel;
  }

  function setActiveProgrammingLanguage(language) {
    activeProgrammingLanguage = resolveProgrammingLanguage(language);
    return activeProgrammingLanguage;
  }

  function setActiveKeyIndexChangeHandler(handler) {
    activeKeyIndexChangeHandler = typeof handler === 'function' ? handler : null;
  }

  return {
    initializeGeminiService,
    initializeOpenAiCompatibleService,
    initializeOllamaService,
    initializeAntigravityService,
    initializeOpenCodeService,
    initializeCliAgentService,
    initializeAiService,
    setKeys,
    getApiKeys,
    hasApiKeys,
    getActiveApiKey,
    getActiveApiKeyIndex: () => activeApiKeyIndex,
    switchToNextKey,
    executeWithKeyFailover,
    cancelActiveRequests,
    getProviderHealth,
    isAllKeysUnavailableError,
    setActiveKeyIndexChangeHandler,
    getService,
    getAiProviders,
    getDefaultAiProvider,
    getActiveAiProvider,
    setActiveAiProvider,
    getDefaultAiProviderOrder,
    getAiProviderOrder,
    setAiProviderOrder,
    getDefaultOpenAiCompatibleBaseUrl,
    getDefaultOpenAiCompatibleModel,
    getActiveOpenAiCompatibleApiKey,
    setActiveOpenAiCompatibleApiKey,
    getActiveOpenAiCompatibleBaseUrl,
    setActiveOpenAiCompatibleBaseUrl,
    getActiveOpenAiCompatibleModel,
    setActiveOpenAiCompatibleModel,
    getGeminiModels,
    getDefaultGeminiModel,
    getActiveGeminiModel,
    setActiveGeminiModel,
    getAntigravityModelEntries,
    getAntigravityModels,
    getDefaultAntigravityModel,
    getActiveAntigravityModel: () => activeAntigravityModel,
    setActiveAntigravityModel: (modelName) => {
      activeAntigravityModel = resolveAntigravityModel(modelName);
      return activeAntigravityModel;
    },
    refreshAntigravityModels,
    getOpenCodeModelEntries,
    getOpenCodeModels,
    getFreeOpenCodeModels,
    getDefaultOpenCodeModel,
    getActiveOpenCodeModel: () => activeOpenCodeModel,
    setActiveOpenCodeModel: (modelName) => {
      activeOpenCodeModel = resolveOpenCodeModel(modelName);
      return activeOpenCodeModel;
    },
    refreshOpenCodeModels,
    getDefaultOllamaBaseUrl,
    getDefaultOllamaModel,
    getActiveOllamaBaseUrl,
    setActiveOllamaBaseUrl,
    getActiveOllamaModel,
    setActiveOllamaModel,
    getCliAgentTypes,
    getDefaultCliAgentType,
    getActiveCliAgentType,
    setActiveCliAgentType,
    getActiveCliAgentCmd,
    setActiveCliAgentCmd,
    getProgrammingLanguages,
    getDefaultProgrammingLanguage,
    getActiveProgrammingLanguage,
    setActiveProgrammingLanguage
  };
}

module.exports = {
  GEMINI_ALL_KEYS_UNAVAILABLE_ERROR_CODE,
  createGeminiRuntime
};
