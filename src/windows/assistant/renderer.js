/// <reference path="./renderer-globals.d.ts" />

import { createMessageStore } from './renderer/features/ai-context/message-store.js';
import { buildFilteredAiContextBundle as buildAiContextBundle } from './renderer/features/ai-context/context-bundle.js';
import { updateMessageAiToggleUi as syncMessageAiToggleUi } from './renderer/features/ai-context/toggle-ui.js';
import { createChatUiManager } from './renderer/features/chat/chat-ui-manager.js';
import { createWindowAdjustmentManager } from './renderer/features/layout/window-adjustments.js';
import { createEmbeddedQaManager } from './renderer/features/qa-panel/embedded-qa-manager.js';
import { setupEventListeners as setupEventListenersModule } from './renderer/features/listeners/event-listeners.js';
import { setupLicenseUi } from './renderer/features/license/license-ui.js';
import { setupIpcListeners as setupIpcListenersModule } from './renderer/features/listeners/ipc-listeners.js';
import { createShortcutManager } from './renderer/features/settings/shortcut-manager.js';
import { createSettingsPanelManager } from './renderer/features/settings/settings-panel-manager.js';
import { createTranscriptionManager } from './renderer/features/transcription/transcription-manager.js';

import {
    createTranscriptionSourceState,
    normalizeSource as normalizeAssemblySource,
    sourceLabel as resolveSourceLabel
} from './renderer/features/assembly-ai/source-state.js';
import { createAudioPipeline } from './renderer/features/assembly-ai/audio-pipeline.js';
import { createTranscriptBufferManager } from './renderer/features/assembly-ai/transcript-buffer.js';
// Renderer with AssemblyAI Streaming Transcription - Real-time & Accurate!
// Uses AssemblyAI WebSocket API for live speech-to-text

let screenshotsCount = 0;
let isAnalyzing = false;
let stealthHideTimeout = null;
const THEME_STORAGE_KEY = 'assistant-theme';
const THEME_LIGHT = 'light';
const THEME_DARK = 'dark';
let activeTheme = THEME_LIGHT;
const AI_CONTEXT_CHAR_BUDGET = 12000;
const messageStore = createMessageStore();
let chatMessagesArray = messageStore.getMessages();
const transcriptionSourceState = createTranscriptionSourceState();

// Source selection state (default: host/system on, mic off)
const selectedSources = transcriptionSourceState.selectedSources;

const audioPipeline = createAudioPipeline({
    sendAudioChunk: (source, audioBuffer) => {
        window.electronAPI.sendAudioChunk(source, audioBuffer);
    },
    addMonitorLog: (...args) => addMonitorLog(...args)
});

const transcriptBufferManager = createTranscriptBufferManager({
    mergeWindowMs: 3500,
    onBuffer: ({ source, text, segments }) => {
        addMonitorLog('info', 'final-buffer', 'Buffered transcript segment', source, {
            segments,
            chars: text.length
        });
    },
    onFlush: ({ source, text, reason, segments }) => {
        if (source === 'system') {
            addChatMessage('voice-system', text);
        } else {
            addChatMessage('voice-mic', text);
        }

        addMonitorLog('info', 'final-flush', 'Merged transcript committed', source, {
            reason,
            segments,
            chars: text.length
        });
        showFeedback('Captured', 'success');

        handleAutoCopilotTranscript({ source, text });
    }
});


// DOM elements
const statusText = document.getElementById('status-text');
const screenshotCount = document.getElementById('screenshot-count');
const resultsPanel = document.getElementById('results-panel');
const resultText = document.getElementById('result-text');
const loadingOverlay = document.getElementById('loading-overlay');
const cancelAiBtn = document.getElementById('cancel-ai-btn');
const chatCancelBtn = document.getElementById('chat-cancel-btn');
const emergencyOverlay = document.getElementById('emergency-overlay');
const chatContainer = document.getElementById('chat-container');
const chatMessagesElement = document.getElementById('chat-messages');
const chatComposer = document.getElementById('chat-composer');
const chatManualInput = document.getElementById('chat-manual-input');
const chatManualSend = document.getElementById('chat-manual-send');
const chatAutoScrollToggle = document.getElementById('chat-autoscroll-toggle');

const AUTOSCROLL_STORAGE_KEY = 'app.autoScrollEnabled';
let autoScrollEnabledState = (() => {
    try {
        const raw = localStorage.getItem(AUTOSCROLL_STORAGE_KEY);
        if (raw === null) return true;
        return raw === '1';
    } catch (_) {
        return true;
    }
})();
function isAutoScrollEnabled() { return autoScrollEnabledState; }
function setAutoScrollEnabled(value) {
    autoScrollEnabledState = !!value;
    try { localStorage.setItem(AUTOSCROLL_STORAGE_KEY, autoScrollEnabledState ? '1' : '0'); } catch (_) {}
    paintAutoScrollToggle();
}
function paintAutoScrollToggle() {
    if (!chatAutoScrollToggle) return;
    const enabled = autoScrollEnabledState;
    chatAutoScrollToggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    chatAutoScrollToggle.classList.toggle('off', !enabled);
    chatAutoScrollToggle.setAttribute('data-tooltip', enabled ? 'Auto-scroll on (click to disable)' : 'Auto-scroll off (click to enable)');
    chatAutoScrollToggle.removeAttribute('title');
}

const mobileServerPill = document.getElementById('mobile-server-pill');
const mobileServerPillLabel = document.getElementById('mobile-server-pill-label');
let mobileServerStatus = { listening: false, port: 7823, urls: [], clientCount: 0, error: null };

function paintMobileServerPill() {
    if (!mobileServerPill || !mobileServerPillLabel) return;

    mobileServerPill.classList.remove('off', 'idle', 'connected');

    if (!mobileServerStatus.listening) {
        mobileServerPill.classList.add('off');
        mobileServerPillLabel.textContent = mobileServerStatus.error ? 'Mobile · error' : 'Mobile · off';
        mobileServerPill.setAttribute('data-tooltip', mobileServerStatus.error
            ? `Mobile companion not running: ${mobileServerStatus.error}`
            : 'Mobile companion not running');
        mobileServerPill.removeAttribute('title');
        return;
    }

    const firstReal = mobileServerStatus.urls.find((u) => !u.virtual) || mobileServerStatus.urls[0];
    const firstUrl = firstReal?.url;
    const count = mobileServerStatus.clientCount || 0;
    mobileServerPill.classList.add(count > 0 ? 'connected' : 'idle');

    if (firstUrl) {
        mobileServerPillLabel.textContent = firstUrl.replace(/^http:\/\//, '') + (count > 0 ? ` · ${count}` : '');
    } else {
        mobileServerPillLabel.textContent = `:${mobileServerStatus.port}` + (count > 0 ? ` · ${count}` : ' · no LAN');
    }

    const lines = [
        count > 0
            ? `Mobile companion: ${count} client(s) connected`
            : 'Mobile companion listening (no clients yet — click for help)',
        ...mobileServerStatus.urls.map(({ url, name, virtual }) => virtual
            ? `${url}  (${name}) — virtual adapter, phone probably cannot reach this`
            : `${url}  (${name})`
        )
    ];
    if (mobileServerStatus.urls.length === 0) {
        lines.push('No non-loopback IPv4 interface detected.');
    }
    if (mobileServerStatus.urls.some((u) => u.virtual) && mobileServerStatus.urls.some((u) => !u.virtual)) {
        lines.push('Use the first non-virtual URL on the phone.');
    }
    lines.push('');
    lines.push('Click to copy URL. If the phone times out, run this once in elevated PowerShell:');
    lines.push('  New-NetFirewallRule -DisplayName "Local Companion" -Direction Inbound -LocalPort 7823 -Protocol TCP -Action Allow -Profile Any');
    mobileServerPill.setAttribute('data-tooltip', lines.join('\n'));
    mobileServerPill.removeAttribute('title');
}

function copyMobileUrlPickReal() {
    return mobileServerStatus.urls.find((u) => !u.virtual)?.url || mobileServerStatus.urls[0]?.url;
}

async function copyMobileUrlToClipboard() {
    const url = copyMobileUrlPickReal();
    if (!url) {
        showFeedback('Mobile server has no LAN URL yet', 'error');
        return;
    }
    try {
        await navigator.clipboard.writeText(url);
        showFeedback(`Copied ${url}`, 'success');
    } catch (err) {
        showFeedback('Could not copy URL', 'error');
    }
}
const transcriptionToggle = document.getElementById('transcription-toggle');
const sourceSystemToggle = document.getElementById('source-system-toggle');
const sourceMicToggle = document.getElementById('source-mic-toggle');
const monitorMasterState = document.getElementById('monitor-master-state');
const monitorStatusSystem = document.getElementById('monitor-status-system');
const monitorStatusMic = document.getElementById('monitor-status-mic');
const monitorLiveSystem = document.getElementById('monitor-live-system');
const monitorLiveMic = document.getElementById('monitor-live-mic');
const monitorLogList = document.getElementById('monitor-log-list');
const windowResizeHandles = document.querySelectorAll('[data-resize-handle]');
const dragHandle = document.querySelector('.drag-handle');

const screenshotBtn = document.getElementById('screenshot-btn');
const analyzeBtn = document.getElementById('analyze-btn');
const screenAiBtn = document.getElementById('screen-ai-btn');
const clearBtn = document.getElementById('clear-btn');
const hideBtn = document.getElementById('hide-btn');
const closeResultsBtn = document.getElementById('close-results');
const closeAppBtn = document.getElementById('close-app-btn');
const closeConfirmationDialog = document.getElementById('close-confirmation-dialog');
const cancelCloseBtn = document.getElementById('cancel-close-btn');
const confirmCloseBtn = document.getElementById('confirm-close-btn');

// New Cluely-style buttons
const suggestBtn = document.getElementById('suggest-btn');
const notesBtn = document.getElementById('notes-btn');
const insightsBtn = document.getElementById('insights-btn');
const themeToggleBtn = document.getElementById('theme-toggle-btn');

// Settings elements
const settingsBtn = document.getElementById('settings-btn');
const settingsPanel = document.getElementById('settings-panel');
const closeSettingsBtn = document.getElementById('close-settings');
const saveSettingsBtn = document.getElementById('save-settings-btn');
const settingAiProvider = document.getElementById('setting-ai-provider');
const geminiSettingsGroup = document.getElementById('gemini-settings-group');
const ollamaSettingsGroup = document.getElementById('ollama-settings-group');
const antigravitySettingsGroup = document.getElementById('antigravity-settings-group');
const settingAntigravityModel = document.getElementById('setting-antigravity-model');
const refreshAntigravityModelsBtn = document.getElementById('refresh-antigravity-models');
const opencodeSettingsGroup = document.getElementById('opencode-settings-group');
const settingOpencodeModel = document.getElementById('setting-opencode-model');
const syncOpencodeModelsBtn = document.getElementById('sync-opencode-models');
const opencodeFreeOnlyToggle = document.getElementById('opencode-free-only-toggle');
const opencodeSetupStatus = document.getElementById('opencode-setup-status');
const cliAgentSettingsGroup = document.getElementById('cli-agent-settings-group');
const settingCliAgentType = document.getElementById('setting-cli-agent-type');
const settingCliAgentCmd = document.getElementById('setting-cli-agent-cmd');
const cliAgentCustomGroup = document.getElementById('cli-agent-custom-group');
const settingGeminiKey = document.getElementById('setting-gemini-key');
const toggleGeminiKeyVisibilityBtn = document.getElementById('toggle-gemini-key-visibility');
const settingGeminiModel = document.getElementById('setting-gemini-model');
const openaiCompatibleSettingsGroup = document.getElementById('openai-compatible-settings-group');
const settingOpenAiCompatBaseUrl = document.getElementById('setting-openai-compat-base-url');
const settingOpenAiCompatKey = document.getElementById('setting-openai-compat-key');
const toggleOpenAiCompatKeyVisibilityBtn = document.getElementById('toggle-openai-compat-key-visibility');
const settingOpenAiCompatModel = document.getElementById('setting-openai-compat-model');
const aiProviderOrderList = document.getElementById('ai-provider-order-list');
const settingOllamaBaseUrl = document.getElementById('setting-ollama-base-url');
const settingOllamaModel = document.getElementById('setting-ollama-model');
const settingOllamaModelSelect = document.getElementById('setting-ollama-model-select');
const fetchOllamaModelsBtn = document.getElementById('fetch-ollama-models');
const settingProgrammingLanguage = document.getElementById('setting-programming-language');
const settingAssemblyKey = document.getElementById('setting-assembly-key');
const toggleAssemblyKeyVisibilityBtn = document.getElementById('toggle-assembly-key-visibility');
const settingAssemblyModel = document.getElementById('setting-assembly-model');
const settingWindowOpacity = document.getElementById('setting-window-opacity');
const settingWindowOpacityValue = document.getElementById('setting-window-opacity-value');
const settingCandidateResume = document.getElementById('setting-candidate-resume');
const settingJobDescription = document.getElementById('setting-job-description');
const settingCompanyInfo = document.getElementById('setting-company-info');
const settingProjectDetails = document.getElementById('setting-project-details');
const settingWipeHistoryOnExit = document.getElementById('setting-wipe-history-on-exit');
const autoCopilotPill = document.getElementById('auto-copilot-pill');
const oaModePill = document.getElementById('oa-mode-pill');
const qaWindowPill = document.getElementById('qa-window-pill');
const clickThroughPill = document.getElementById('click-through-pill');
const clickThroughPillLabel = document.getElementById('click-through-pill-label');
const pointerStealthPill = document.getElementById('pointer-stealth-pill');
const pointerStealthPillLabel = document.getElementById('pointer-stealth-pill-label');
const systemChecksPill = document.getElementById('system-checks-pill');
let isClickThroughActive = false;
let activePointerMode = 'stealth';
let stealthCursorInstance = null;

function paintPointerStealthPill(mode) {
    activePointerMode = mode || 'stealth';
    if (!pointerStealthPill) return;

    pointerStealthPill.classList.remove('on', 'hidden-mode', 'system-mode');

    if (activePointerMode === 'stealth') {
        pointerStealthPill.classList.add('on');
        if (pointerStealthPillLabel) pointerStealthPillLabel.textContent = 'Pointer: Stealth';
        pointerStealthPill.setAttribute('data-tooltip', 'Pointer Stealth (Alt+Shift+M): Hidden from interviewer on screen share, visible only to you');
    } else if (activePointerMode === 'hidden') {
        pointerStealthPill.classList.add('hidden-mode');
        if (pointerStealthPillLabel) pointerStealthPillLabel.textContent = 'Pointer: Hidden';
        pointerStealthPill.setAttribute('data-tooltip', 'Pointer Hidden (Alt+Shift+M): Mouse pointer hidden for zero distraction. Press Alt+Shift+M to show');
    } else {
        pointerStealthPill.classList.add('system-mode');
        if (pointerStealthPillLabel) pointerStealthPillLabel.textContent = 'Pointer: System';
        pointerStealthPill.setAttribute('data-tooltip', 'Pointer System: Standard OS cursor visible');
    }
}

function paintClickThroughPill() {
    if (!clickThroughPill) return;
    clickThroughPill.classList.toggle('active', isClickThroughActive);
    clickThroughPill.classList.toggle('off', !isClickThroughActive);
    clickThroughPill.setAttribute('aria-pressed', isClickThroughActive ? 'true' : 'false');
    if (clickThroughPillLabel) {
        clickThroughPillLabel.textContent = isClickThroughActive ? 'Ghost: ON' : 'Ghost: OFF';
    }
    clickThroughPill.setAttribute('data-tooltip', isClickThroughActive
        ? 'Ghost Mode Active (Alt+Shift+P): Clicks pass directly through to VS Code / Notepad'
        : 'Ghost Mode (Alt+Shift+P): Click & type directly into VS Code / Notepad through the overlay');
    clickThroughPill.removeAttribute('title');
}

async function toggleClickThroughMode() {
    if (window.electronAPI?.toggleClickThrough) {
        const res = await window.electronAPI.toggleClickThrough();
        if (typeof res?.clickThroughEnabled === 'boolean') {
            isClickThroughActive = res.clickThroughEnabled;
            paintClickThroughPill();
            showFeedback(isClickThroughActive ? 'Ghost Mode ON: Pass-through to VS Code active' : 'Ghost Mode OFF: Controls interactive', 'info');
        }
    }
}
const systemChecksModal = document.getElementById('system-checks-modal');
const closeSystemChecksBtn = document.getElementById('close-system-checks-btn');
const recheckSystemBtn = document.getElementById('recheck-system-btn');
const dismissSystemChecksBtn = document.getElementById('dismiss-system-checks-btn');
const systemChecksList = document.getElementById('system-checks-list');
const settingsShortcutsList = document.getElementById('settings-shortcuts-list');

// OA Mode state & handlers
const OA_MODE_STORAGE_KEY = 'app.oaModeEnabled';
let oaModeEnabledState = (() => {
    try {
        const raw = localStorage.getItem(OA_MODE_STORAGE_KEY);
        if (raw === null) return false;
        return raw === '1';
    } catch (_) {
        return false;
    }
})();

function isOaModeEnabled() { return oaModeEnabledState; }

function setOaModeEnabled(value) {
    oaModeEnabledState = !!value;
    try { localStorage.setItem(OA_MODE_STORAGE_KEY, oaModeEnabledState ? '1' : '0'); } catch (_) {}
    paintOaModePill();
    showFeedback(oaModeEnabledState ? 'OA Mode ON (Code & Solutions)' : 'OA Mode OFF', 'info');
}

function paintOaModePill() {
    if (!oaModePill) return;
    const enabled = oaModeEnabledState;
    oaModePill.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    oaModePill.classList.toggle('active', enabled);
    oaModePill.classList.toggle('off', !enabled);
    const label = oaModePill.querySelector('#oa-mode-pill-label');
    if (label) {
        label.textContent = enabled ? 'OA Mode ON' : 'OA Mode OFF';
    }
    oaModePill.setAttribute('data-tooltip', enabled
        ? 'Online Assessment (OA) Mode ON: Solves LeetCode, MCQs & SQL directly with code'
        : 'OA Mode OFF: Click to enable direct code & assessment solver mode');
    oaModePill.removeAttribute('title');
}

// Parakeet Auto-Copilot state & handlers
const AUTO_COPILOT_STORAGE_KEY = 'app.autoCopilotEnabled';
let autoCopilotEnabledState = (() => {
    try {
        const raw = localStorage.getItem(AUTO_COPILOT_STORAGE_KEY);
        if (raw === null) return true;
        return raw !== '0' && raw !== 'false';
    } catch (_) {
        return true;
    }
})();

function isAutoCopilotEnabled() { return autoCopilotEnabledState; }

function setAutoCopilotEnabled(value) {
    autoCopilotEnabledState = !!value;
    try { localStorage.setItem(AUTO_COPILOT_STORAGE_KEY, autoCopilotEnabledState ? '1' : '0'); } catch (_) {}
    paintAutoCopilotPill();
}

function paintAutoCopilotPill() {
    if (!autoCopilotPill) return;
    const enabled = autoCopilotEnabledState;
    autoCopilotPill.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    autoCopilotPill.classList.toggle('active', enabled);
    autoCopilotPill.classList.toggle('off', !enabled);
    const label = autoCopilotPill.querySelector('#auto-copilot-pill-label');
    if (label) {
        label.textContent = enabled ? 'Auto Copilot ON' : 'Auto Copilot OFF';
    }
    autoCopilotPill.setAttribute('data-tooltip', enabled
        ? 'Parakeet Auto-Copilot ON: Automatically evaluates interview questions in real time'
        : 'Auto Copilot OFF: Click to enable hands-free interview assistance');
    autoCopilotPill.removeAttribute('title');
}

let lastAutoCopilotTriggerTime = 0;
const AUTO_COPILOT_COOLDOWN_MS = 3500;

function looksLikeInterviewQuestion(text) {
    if (!text || typeof text !== 'string') return false;
    const cleaned = text.trim().toLowerCase();
    if (cleaned.length < 5) return false;

    if (cleaned.includes('?')) return true;

    const questionPatterns = [
        /^(how|what|why|when|where|who|which)\b/,
        /\b(can you|could you|would you|tell me|explain|describe|discuss|elaborate|give me|share|walk me through|how do you|how would you|what is|what are|what's|have you ever)\b/,
        /\b(implement|design|write a|code a|write code|solve|find the|calculate|optimize|refactor|debug|reverse|sort)\b/,
        /\b(difference between|pros and cons|trade-offs|time complexity|space complexity|big o|under the hood)\b/,
        /\b(suppose you|assume you|let's say|imagine|given an array|given a string|given a binary|leetcode|sql query)\b/
    ];

    return questionPatterns.some((pattern) => pattern.test(cleaned));
}

function handleAutoCopilotTranscript({ source, text }) {
    if (!autoCopilotEnabledState) return;

    const now = Date.now();
    if (now - lastAutoCopilotTriggerTime < AUTO_COPILOT_COOLDOWN_MS) {
        return;
    }

    if (isAiActionInFlight('askAi') || isAiActionInFlight('suggest')) {
        return;
    }

    const trimmed = (text || '').trim();
    if (trimmed.length < 8) return;

    const isQuestion = looksLikeInterviewQuestion(trimmed);
    // In live interviews: any utterance captured from system (interviewer's voice) with >= 8 characters,
    // or any question from mic/system triggers instant AI evaluation.
    const isSystemInterviewSpeech = source === 'system' && (isQuestion || trimmed.length >= 8);
    const isMicQuestion = source === 'mic' && (isQuestion || trimmed.length >= 12);

    if (isSystemInterviewSpeech || isMicQuestion || isQuestion) {
        lastAutoCopilotTriggerTime = now;
        addMonitorLog('info', 'auto-copilot-trigger', 'Auto-evaluating with Antigravity', source, {
            length: trimmed.length,
            isQuestion
        });
        showFeedback('Evaluating interviewer question with Antigravity...', 'info');
        askAiWithSessionContext({ silentOverlay: true }).catch((err) => {
            console.error('Auto copilot evaluation error:', err);
        });
    }
}

// Timer
let startTime = Date.now();
let timerInterval;
const MIN_WINDOW_WIDTH = 480;
const MIN_WINDOW_HEIGHT = 70;
const MAX_CHAT_INPUT_HEIGHT = 88;

let isCloseConfirmationOpen = false;
let hasGeminiApiKeysConfigured = false;
let hasAssemblyAiApiKeyConfigured = false;
const aiActionInFlightState = {
    askAi: false,
    screenAi: false,
    suggest: false,
    notes: false,
    insights: false
};
const shortcutManager = createShortcutManager({ settingsShortcutsList });
const windowAdjustmentManager = createWindowAdjustmentManager({
    windowResizeHandles,
    dragHandle,
    chatContainer,
    minWindowWidth: MIN_WINDOW_WIDTH,
    minWindowHeight: MIN_WINDOW_HEIGHT,
    onViewportResize: () => {
        autoResizeManualInput();
    }
});
const chatUiManager = createChatUiManager({
    chatContainer,
    chatMessagesElement,
    chatComposer,
    chatManualInput,
    chatManualSend,
    messageStore,
    maxChatInputHeight: MAX_CHAT_INPUT_HEIGHT,
    escapeHtml: (value) => escapeHtml(value),
    updateUi: () => updateUI(),
    onMessagesChanged: (messages) => {
        chatMessagesArray = messages;
    },
    showFeedback: (message, type) => showFeedback(message, type),
    addMonitorLog: (...args) => addMonitorLog(...args),
    isAutoScrollEnabled,
    onMessageSubmitted: (text) => {
        handleBtwDirectQuestion(text).catch((err) => {
            console.error('Manual /btw question evaluation error:', err);
        });
    }
});
const settingsPanelManager = createSettingsPanelManager({
    settingsPanel,
    settingAiProvider,
    geminiSettingsGroup,
    ollamaSettingsGroup,
    antigravitySettingsGroup,
    settingAntigravityModel,
    refreshAntigravityModelsBtn,
    opencodeSettingsGroup,
    settingOpencodeModel,
    syncOpencodeModelsBtn,
    opencodeFreeOnlyToggle,
    opencodeSetupStatus,
    cliAgentSettingsGroup,
    settingCliAgentType,
    settingCliAgentCmd,
    cliAgentCustomGroup,
    settingGeminiKey,
    toggleGeminiKeyVisibilityBtn,
    settingGeminiModel,
    openaiCompatibleSettingsGroup,
    settingOpenAiCompatBaseUrl,
    settingOpenAiCompatKey,
    toggleOpenAiCompatKeyVisibilityBtn,
    settingOpenAiCompatModel,
    aiProviderOrderList,
    settingProgrammingLanguage,
    settingOllamaBaseUrl,
    settingOllamaModel,
    settingOllamaModelSelect,
    fetchOllamaModelsBtn,
    settingAssemblyKey,
    toggleAssemblyKeyVisibilityBtn,
    settingAssemblyModel,
    settingWindowOpacity,
    settingWindowOpacityValue,
    settingCandidateResume,
    settingJobDescription,
    settingCompanyInfo,
    settingProjectDetails,
    settingWipeHistoryOnExit,
    applySettingsShortcutConfig: (settings) => applySettingsShortcutConfig(settings),
    showFeedback: (message, type) => showFeedback(message, type),
    onSettingsSaved: (settings) => {
        applyApiKeyAvailabilityFromSettings(settings);
        if (typeof settings?.autoCopilotEnabled === 'boolean') {
            setAutoCopilotEnabled(settings.autoCopilotEnabled);
        }
        if (typeof settings?.oaModeEnabled === 'boolean') {
            setOaModeEnabled(settings.oaModeEnabled);
        }
        updateUI();
    }
});
const transcriptionManager = createTranscriptionManager({
    transcriptionSourceState,
    normalizeSourceRule: normalizeAssemblySource,
    sourceLabelRule: resolveSourceLabel,
    audioPipeline,
    transcriptBufferManager,
    chatMessagesElement,
    transcriptionToggle,
    sourceSystemToggle,
    sourceMicToggle,
    monitorMasterState,
    monitorStatusSystem,
    monitorStatusMic,
    monitorLiveSystem,
    monitorLiveMic,
    monitorLogList,
    addChatMessage: (type, content, options) => addChatMessage(type, content, options),
    showFeedback: (message, type) => showFeedback(message, type),
    isAutoScrollEnabled,
    isChatNearBottom: () => chatUiManager.isChatNearBottom()
});

let isQaWindowOpen = false;
let embeddedQaManager = null;

function initEmbeddedQaPanel() {
    if (embeddedQaManager) return;
    embeddedQaManager = createEmbeddedQaManager({
        panelEl: document.getElementById('embedded-qa-panel'),
        listEl: document.getElementById('embedded-qa-list'),
        emptyEl: document.getElementById('embedded-qa-empty'),
        countEl: document.getElementById('embedded-qa-count'),
        clearBtn: document.getElementById('embedded-qa-clear-btn'),
        detachBtn: document.getElementById('detach-qa-btn'),
        closeBtn: document.getElementById('close-embedded-qa-btn'),
        windowApi: window.electronAPI,
        writeTextToClipboard,
        stripModelAttribution,
        showFeedback,
        onStateChange: () => {
            paintQaWindowPill();
        }
    });
    embeddedQaManager.init();
    if (window.electronAPI?.onQaWindowStatus) {
        window.electronAPI.onQaWindowStatus((status) => {
            isQaWindowOpen = Boolean(status?.isOpen);
            paintQaWindowPill();
        });
    }
}

async function toggleQaWindow() {
    if (isQaWindowOpen && window.electronAPI?.toggleQaWindow) {
        try {
            const res = await window.electronAPI.toggleQaWindow(false);
            isQaWindowOpen = Boolean(res?.isOpen);
        } catch (err) {
            console.error('Failed to close detached QA window:', err);
        }
        embeddedQaManager?.setOpen(true);
        paintQaWindowPill();
        return;
    }

    if (embeddedQaManager) {
        const nextOpen = !embeddedQaManager.isOpen();
        embeddedQaManager.setOpen(nextOpen);
        paintQaWindowPill();
        return;
    }

    if (!window.electronAPI?.toggleQaWindow) return;
    try {
        const res = await window.electronAPI.toggleQaWindow();
        isQaWindowOpen = Boolean(res?.isOpen);
        paintQaWindowPill();
        showFeedback(isQaWindowOpen ? 'Q&A Companion Window opened' : 'Q&A Companion Window closed', 'info');
    } catch (err) {
        console.error('Failed to toggle QA window:', err);
    }
}

function paintQaWindowPill() {
    if (!qaWindowPill) return;
    const isEmbeddedOpen = Boolean(embeddedQaManager?.isOpen());
    const isActive = isQaWindowOpen || isEmbeddedOpen;
    qaWindowPill.classList.toggle('active', isActive);
    qaWindowPill.classList.toggle('off', !isActive);
    qaWindowPill.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    const label = qaWindowPill.querySelector('#qa-window-pill-label');
    if (label) {
        label.textContent = isQaWindowOpen
            ? 'Q&A: Detached'
            : (isEmbeddedOpen ? 'Q&A: Open' : 'Q&A Panel');
    }
}

async function runSystemChecks() {
    if (!systemChecksList) return;
    systemChecksList.innerHTML = '<div style="text-align:center;padding:24px;color:#94a3b8;font-size:12px;">Testing Antigravity CLI, Windows Display Protection, and Audio subsystems...</div>';
    try {
        const result = await window.electronAPI?.runSystemReadinessChecks?.();
        if (!result || !result.checks) {
            systemChecksList.innerHTML = '<div style="color:#f87171;padding:12px;">Failed to run readiness diagnostics.</div>';
            return;
        }

        systemChecksList.innerHTML = '';
        result.checks.forEach(check => {
            const row = document.createElement('div');
            row.className = 'check-item-row';
            const statusClass = check.status || 'warn';
            const statusLabel = check.status === 'pass' ? 'PASS' : (check.status === 'fail' ? 'FAIL' : 'WARN');

            row.innerHTML = `
                <div class="check-status-badge ${statusClass}">${statusLabel}</div>
                <div class="check-content">
                    <div class="check-name">${escapeHtml(check.name)}</div>
                    <div class="check-summary">${escapeHtml(check.summary || '')}</div>
                    <div class="check-details">${escapeHtml(check.details || '')}</div>
                </div>
            `;
            systemChecksList.appendChild(row);
        });
    } catch (err) {
        systemChecksList.innerHTML = `<div style="color:#f87171;padding:12px;">Diagnostics error: ${escapeHtml(err.message)}</div>`;
    }
}

function openSystemChecksModal() {
    if (!systemChecksModal) return;
    systemChecksModal.classList.remove('hidden');
    runSystemChecks();
}

function closeSystemChecksModal() {
    if (!systemChecksModal) return;
    systemChecksModal.classList.add('hidden');
}

// In-DOM Stealth Tooltips (excluded from most screen-share capture, replaces native OS tooltips)
function setupStealthTooltips() {
    const tooltipEl = document.getElementById('stealth-tooltip') || (() => {
        const el = document.createElement('div');
        el.id = 'stealth-tooltip';
        el.className = 'stealth-tooltip';
        el.setAttribute('aria-hidden', 'true');
        document.body.appendChild(el);
        return el;
    })();

    function sanitize(root = document) {
        const list = root.querySelectorAll ? root.querySelectorAll('[title]') : [];
        list.forEach((el) => {
            const tip = el.getAttribute('title');
            if (tip) {
                el.setAttribute('data-tooltip', tip);
                el.removeAttribute('title');
            }
        });
        if (root.getAttribute && root.getAttribute('title')) {
            const tip = root.getAttribute('title');
            root.setAttribute('data-tooltip', tip);
            root.removeAttribute('title');
        }
    }

    sanitize();

    try {
        const obs = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.type === 'attributes' && m.attributeName === 'title' && m.target?.getAttribute?.('title')) {
                    const tip = m.target.getAttribute('title');
                    m.target.setAttribute('data-tooltip', tip);
                    m.target.removeAttribute('title');
                } else if (m.type === 'childList') {
                    m.addedNodes.forEach((node) => {
                        if (node.nodeType === Node.ELEMENT_NODE) {
                            sanitize(node);
                        }
                    });
                }
            }
        });
        obs.observe(document.documentElement, { attributes: true, attributeFilter: ['title'], subtree: true, childList: true });
    } catch (_) {}

    let tooltipTimeout = null;
    let currentTarget = null;

    function hideTooltip() {
        if (tooltipTimeout) {
            clearTimeout(tooltipTimeout);
            tooltipTimeout = null;
        }
        tooltipEl.classList.remove('visible');
        tooltipEl.style.display = 'none';
        currentTarget = null;
    }

    function showTooltip(target, text) {
        if (!text) return;
        tooltipEl.textContent = text;
        tooltipEl.style.display = 'block';

        const rect = target.getBoundingClientRect();
        const tipRect = tooltipEl.getBoundingClientRect();

        let top = rect.top - tipRect.height - 6;
        if (top < 6) {
            top = rect.bottom + 6;
        }
        let left = rect.left + (rect.width - tipRect.width) / 2;
        if (left < 6) left = 6;
        if (left + tipRect.width > window.innerWidth - 6) {
            left = window.innerWidth - tipRect.width - 6;
        }

        tooltipEl.style.top = `${Math.round(top)}px`;
        tooltipEl.style.left = `${Math.round(left)}px`;
        tooltipEl.classList.add('visible');
    }

    document.addEventListener('pointerover', (e) => {
        const target = e.target.closest?.('[data-tooltip]');
        if (!target) {
            if (currentTarget && !e.target.closest?.('#stealth-tooltip')) {
                hideTooltip();
            }
            return;
        }
        if (target === currentTarget) return;
        currentTarget = target;
        const text = target.getAttribute('data-tooltip');
        if (!text) {
            hideTooltip();
            return;
        }
        if (tooltipTimeout) clearTimeout(tooltipTimeout);
        tooltipTimeout = setTimeout(() => {
            if (currentTarget === target) {
                showTooltip(target, text);
            }
        }, 180);
    });

    document.addEventListener('pointerout', (e) => {
        const target = e.target.closest?.('[data-tooltip]');
        if (target && target === currentTarget) {
            hideTooltip();
        }
    });

    document.addEventListener('pointerdown', hideTooltip);
    window.addEventListener('blur', hideTooltip);
    window.addEventListener('scroll', hideTooltip, true);
}

// Initialize
async function init() {
    setupStealthTooltips();
    if (window.StealthCursor?.initStealthCursor && !stealthCursorInstance) {
        stealthCursorInstance = window.StealthCursor.initStealthCursor({
            onModeChange: (mode) => {
                paintPointerStealthPill(mode);
                if (mode === 'stealth') {
                    showFeedback('🎯 Pointer: Stealth (Visible to you, Hidden from Screen Share)', 'info');
                } else if (mode === 'hidden') {
                    showFeedback('🚫 Pointer: Hidden (Zero Distraction)', 'info');
                } else if (mode === 'system') {
                    showFeedback('🖱️ Pointer: System Standard', 'info');
                }
            },
            getInitialStatus: () => window.electronAPI?.getPointerVisibilityStatus?.(),
            toggleApi: () => window.electronAPI?.togglePointerVisibility?.(),
            onPointerVisibilityChanged: (cb) => window.electronAPI?.onPointerVisibilityChanged?.(cb)
        });
    }
    console.log('Initializing renderer with Vosk Live Transcription...');

    if (typeof window.electronAPI !== 'undefined') {
        console.log('electronAPI is available');
    } else {
        console.error('electronAPI not available');
        showFeedback('electronAPI not available', 'error');
    }

    const settings = await loadShortcutConfig();
    setupEventListeners();
    setupIpcListeners();
    setupLicenseUi({ windowApi: window.electronAPI });
    initEmbeddedQaPanel();
    setupWindowAdjustments();
    if (window.StealthCursor?.initSelectionCopySupport) {
        window.StealthCursor.initSelectionCopySupport({
            setFocusable: (enabled) => window.electronAPI?.setWindowFocusable?.(enabled),
            writeTextToClipboard
        });
    }
    if (chatAutoScrollToggle) {
        chatAutoScrollToggle.addEventListener('click', () => setAutoScrollEnabled(!autoScrollEnabledState));
        paintAutoScrollToggle();
    }
    if (window.electronAPI?.onClearFromMobile) {
        window.electronAPI.onClearFromMobile(() => {
            screenshotsCount = 0;
            messageStore.clear();
            chatMessagesArray = messageStore.getMessages();
            chatMessagesElement.innerHTML = '';
            updateUI();
            showFeedback('Cleared from mobile', 'info');
        });
    }
    if (mobileServerPill) {
        mobileServerPill.addEventListener('click', copyMobileUrlToClipboard);
        paintMobileServerPill();
        if (window.electronAPI?.onMobileServerStatus) {
            window.electronAPI.onMobileServerStatus((data) => {
                mobileServerStatus = { ...mobileServerStatus, ...(data || {}) };
                paintMobileServerPill();
            });
        }
        if (window.electronAPI?.onOpenCodeSetupStatus) {
            window.electronAPI.onOpenCodeSetupStatus((status) => {
                settingsPanelManager.updateOpenCodeStatus(status);
            });
        }
        if (window.electronAPI?.getMobileServerStatus) {
            window.electronAPI.getMobileServerStatus().then((data) => {
                if (data && typeof data === 'object') {
                    mobileServerStatus = { ...mobileServerStatus, ...data };
                    paintMobileServerPill();
                }
            }).catch(() => {});
        }
    }
    if (autoCopilotPill) {
        autoCopilotPill.addEventListener('click', () => {
            setAutoCopilotEnabled(!autoCopilotEnabledState);
            showFeedback(autoCopilotEnabledState ? 'Auto Copilot ON (Hands-free mode active)' : 'Auto Copilot OFF', 'info');
        });
        paintAutoCopilotPill();
    }
    if (oaModePill) {
        oaModePill.addEventListener('click', () => {
            setOaModeEnabled(!oaModeEnabledState);
        });
        paintOaModePill();
    }
    if (qaWindowPill) {
        qaWindowPill.addEventListener('click', () => {
            toggleQaWindow();
        });
        paintQaWindowPill();
    }
    if (clickThroughPill) {
        clickThroughPill.addEventListener('click', () => {
            toggleClickThroughMode();
        });
        paintClickThroughPill();
    }
    if (pointerStealthPill) {
        pointerStealthPill.addEventListener('click', async () => {
            if (stealthCursorInstance) {
                await stealthCursorInstance.toggle();
            } else if (window.electronAPI?.togglePointerVisibility) {
                await window.electronAPI.togglePointerVisibility();
            }
        });
        paintPointerStealthPill(stealthCursorInstance ? stealthCursorInstance.getMode() : 'stealth');
    }
    if (window.electronAPI?.onClickThroughModeChanged) {
        window.electronAPI.onClickThroughModeChanged((enabled) => {
            isClickThroughActive = Boolean(enabled);
            paintClickThroughPill();
            showFeedback(isClickThroughActive ? 'Ghost Mode ON: Pass-through active (type in VS Code)' : 'Ghost Mode OFF: HUD buttons interactive', 'info');
        });
    }
    if (window.electronAPI?.getClickThroughStatus) {
        window.electronAPI.getClickThroughStatus().then((res) => {
            if (res && typeof res.clickThroughEnabled === 'boolean') {
                isClickThroughActive = res.clickThroughEnabled;
                paintClickThroughPill();
            }
        }).catch(() => {});
    }
    if (systemChecksPill) {
        systemChecksPill.addEventListener('click', () => {
            openSystemChecksModal();
        });
    }
    if (closeSystemChecksBtn) {
        closeSystemChecksBtn.addEventListener('click', () => {
            closeSystemChecksModal();
        });
    }
    if (recheckSystemBtn) {
        recheckSystemBtn.addEventListener('click', () => {
            runSystemChecks();
        });
    }
    if (dismissSystemChecksBtn) {
        dismissSystemChecksBtn.addEventListener('click', async () => {
            closeSystemChecksModal();
            try {
                await window.electronAPI?.markSystemChecksCompleted?.();
            } catch (_) {}
            showFeedback('System verified. Copilot ready.', 'success');
        });
    }
    if (settings && !settings.hasCompletedInitialChecks) {
        openSystemChecksModal();
    }
    applyTheme(resolveInitialThemePreference(settings), { persist: false });
    updateUI();
    transcriptionManager.updateTranscriptionUI();
    transcriptionManager.renderMonitorState();
    startTimer();

    document.body.style.visibility = 'visible';
    document.body.style.display = 'block';
    const app = document.getElementById('app');
    if (app) {
        app.style.visibility = 'visible';
        app.style.display = 'flex';
    }

    console.log('Renderer initialized - Ready for live transcription!');
    showFeedback('Ready - click transcription to start', 'success');
    addMonitorLog('info', 'init', 'Renderer initialized');
    addMonitorLog('info', 'source-defaults', 'Default sources: Host on, Mic off');
}

function updateWindowOpacityValueLabel(value) {
    settingsPanelManager.updateWindowOpacityValueLabel(value);
}

function parseThemePreference(theme) {
    return theme === THEME_DARK || theme === THEME_LIGHT ? theme : null;
}

function normalizeTheme(theme) {
    return theme === THEME_DARK ? THEME_DARK : THEME_LIGHT;
}

function loadStoredThemePreference() {
    try {
        const savedTheme = window.localStorage?.getItem(THEME_STORAGE_KEY) || '';
        return parseThemePreference(savedTheme) || THEME_LIGHT;
    } catch (error) {
        console.warn('Failed to read saved theme preference:', error);
        return THEME_LIGHT;
    }
}

function resolveInitialThemePreference(settings) {
    const settingsTheme = parseThemePreference(String(settings?.themePreference || '').trim().toLowerCase());
    if (settingsTheme) {
        saveThemePreference(settingsTheme);
        return settingsTheme;
    }

    return loadStoredThemePreference();
}

function saveThemePreference(theme) {
    try {
        window.localStorage?.setItem(THEME_STORAGE_KEY, normalizeTheme(theme));
    } catch (error) {
        console.warn('Failed to save theme preference:', error);
    }
}

function persistThemePreference(theme) {
    const normalizedTheme = normalizeTheme(theme);
    saveThemePreference(normalizedTheme);

    const setThemePreference = window.electronAPI?.setThemePreference;
    if (typeof setThemePreference === 'function') {
        setThemePreference(normalizedTheme).catch((error) => {
            console.warn('Failed to persist theme preference to app state:', error);
        });
    }
}

function updateThemeToggleUi() {
    if (!themeToggleBtn) {
        return;
    }

    const isDarkMode = activeTheme === THEME_DARK;
    const nextThemeLabel = isDarkMode ? 'light' : 'dark';
    const ariaLabel = `Switch to ${nextThemeLabel} mode`;

    themeToggleBtn.classList.toggle('is-dark', isDarkMode);
    themeToggleBtn.setAttribute('aria-pressed', isDarkMode ? 'true' : 'false');
    themeToggleBtn.setAttribute('aria-label', ariaLabel);
    themeToggleBtn.removeAttribute('title');
}

function applyTheme(theme, options = {}) {
    const { persist = true, announce = false } = options;
    activeTheme = normalizeTheme(theme);

    document.body.classList.toggle('theme-dark', activeTheme === THEME_DARK);
    document.documentElement.setAttribute('data-theme', activeTheme);
    updateThemeToggleUi();

    if (persist) {
        persistThemePreference(activeTheme);
    }

    if (announce) {
        showFeedback(activeTheme === THEME_DARK ? 'Dark mode enabled' : 'Light mode enabled', 'info');
    }
}

function toggleThemeMode() {
    const nextTheme = activeTheme === THEME_DARK ? THEME_LIGHT : THEME_DARK;
    applyTheme(nextTheme, { persist: true, announce: true });
}

function applySettingsShortcutConfig(settings) {
    shortcutManager.applySettingsShortcutConfig(settings);
}

function isShortcutPressed(event, shortcutId) {
    return shortcutManager.isShortcutPressed(event, shortcutId);
}

function isAiActionInFlight(actionId) {
    return Boolean(aiActionInFlightState[actionId]);
}

function setAiActionInFlight(actionId, inFlight) {
    if (!Object.prototype.hasOwnProperty.call(aiActionInFlightState, actionId)) {
        return;
    }

    const nextValue = Boolean(inFlight);
    if (aiActionInFlightState[actionId] === nextValue) {
        return;
    }

    aiActionInFlightState[actionId] = nextValue;
    updateUI();
}

async function runAiActionWithLock(actionId, action) {
    if (isAiActionInFlight(actionId)) {
        return false;
    }

    setAiActionInFlight(actionId, true);
    try {
        await action();
        return true;
    } finally {
        setAiActionInFlight(actionId, false);
    }
}

let activeScreenAiStream = null;

function createStreamHandler(actionId) {
    let accumulatedText = '';
    let messageRecord = null;
    let removeChunkListener = null;
    let removeEndListener = null;
    let streamingSession = null;
    let loadingHidden = false;

    function start(headingPrefix) {
        accumulatedText = headingPrefix || '';
        messageRecord = addChatMessage('ai-response', accumulatedText || '...');

        if (messageRecord && typeof chatUiManager?.createStreamingSession === 'function') {
            streamingSession = chatUiManager.createStreamingSession(messageRecord.id);
            if (accumulatedText) {
                streamingSession.appendChunk(accumulatedText);
            }
        }

        removeChunkListener = window.electronAPI.onAiStreamChunk((data) => {
            if (data?.actionId !== actionId) return;
            if (data.reset) {
                accumulatedText = headingPrefix || '';
                if (streamingSession) {
                    streamingSession.reset(accumulatedText);
                } else if (messageRecord) {
                    chatUiManager.updateChatMessageContent(messageRecord.id, accumulatedText || '...', { isStreaming: true });
                }
                return;
            }
            if (!loadingHidden) {
                loadingHidden = true;
                hideLoadingOverlay();
            }
            if (streamingSession) {
                streamingSession.appendChunk(data.text);
            } else if (messageRecord) {
                accumulatedText += data.text;
                chatUiManager.updateChatMessageContent(messageRecord.id, accumulatedText, { isStreaming: true });
            }
        });

        if (typeof window.electronAPI.onAiStreamEnd === 'function') {
            removeEndListener = window.electronAPI.onAiStreamEnd((data) => {
                if (data?.actionId !== actionId) return;
                if (streamingSession) {
                    streamingSession.complete();
                }
            });
        }

        return messageRecord;
    }

    function finalize(finalText) {
        if (streamingSession) {
            streamingSession.complete(finalText);
        } else if (finalText && messageRecord) {
            chatUiManager.updateChatMessageContent(messageRecord.id, finalText, { isStreaming: false });
        }
    }

    function cleanup() {
        if (removeChunkListener) {
            removeChunkListener();
            removeChunkListener = null;
        }
        if (removeEndListener) {
            removeEndListener();
            removeEndListener = null;
        }
        if (streamingSession) {
            streamingSession.abort();
            streamingSession = null;
        }
    }

    return { start, finalize, cleanup };
}

function hasConfiguredGeminiApiKeys(value) {
    const keys = String(value ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
    return keys.length > 0;
}

function hasConfiguredAssemblyAiApiKey(value) {
    return String(value ?? '').trim().length > 0;
}

function applyApiKeyAvailabilityFromSettings(settings) {
    if (!settings || typeof settings !== 'object') {
        hasGeminiApiKeysConfigured = false;
        hasAssemblyAiApiKeyConfigured = false;
        return;
    }

    // Local / CLI providers (Antigravity, OpenCode, Codex, Claude Code, Ollama) don't require API keys
    const noKeyProviders = ['antigravity', 'opencode', 'codex', 'claude-code', 'ollama'];
    if (noKeyProviders.includes(settings.aiProvider)) {
        hasGeminiApiKeysConfigured = true;
    } else if (typeof settings.hasGeminiApiKeys === 'boolean') {
        hasGeminiApiKeysConfigured = settings.hasGeminiApiKeys;
    } else {
        hasGeminiApiKeysConfigured = hasConfiguredGeminiApiKeys(settings.geminiApiKey);
    }

    if (typeof settings.hasAssemblyAiApiKey === 'boolean') {
        hasAssemblyAiApiKeyConfigured = settings.hasAssemblyAiApiKey;
    } else {
        hasAssemblyAiApiKeyConfigured = hasConfiguredAssemblyAiApiKey(settings.assemblyAiApiKey);
    }
}

async function loadShortcutConfig() {
    if (!window.electronAPI?.getSettings) {
        applyApiKeyAvailabilityFromSettings(null);
        return null;
    }

    try {
        const settings = await window.electronAPI.getSettings();
        applySettingsShortcutConfig(settings);
        applyApiKeyAvailabilityFromSettings(settings);
        if (typeof settings?.autoCopilotEnabled === 'boolean') {
            setAutoCopilotEnabled(settings.autoCopilotEnabled);
        }
        if (typeof settings?.oaModeEnabled === 'boolean') {
            setOaModeEnabled(settings.oaModeEnabled);
        }
        return settings;
    } catch (error) {
        console.error('Failed to load shortcut config:', error);
        applyApiKeyAvailabilityFromSettings(null);
        return null;
    }
}

function setupWindowAdjustments() {
    windowAdjustmentManager.setupWindowAdjustments();
}

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isMessageIncludedForAi(message) {
    return messageStore.isIncludedForAi(message);
}

function buildFilteredAiContextBundle({ charBudget = AI_CONTEXT_CHAR_BUDGET, emitTruncationLog = true } = {}) {
    return buildAiContextBundle({
        messages: chatMessagesArray,
        isMessageIncludedForAi,
        charBudget,
        emitTruncationLog,
        onTruncationLog: (dropped, budget) => {
            addMonitorLog(
                'info',
                'context-cap',
                `Trimmed ${dropped} older context message(s) to stay within ${budget} chars`
            );
        }
    });
}

function updateMessageAiToggleUi(message) {
    syncMessageAiToggleUi(chatMessagesElement, message);
}

function toggleChatMessageInclusion(messageId) {
    const message = messageStore.toggleInclusion(messageId);
    if (!message) return;

    chatMessagesArray = messageStore.getMessages();
    updateMessageAiToggleUi(message);
    updateUI();

    const stateText = message.includeInAi ? 'included in' : 'excluded from';
    addMonitorLog('info', 'ai-context-toggle', `Message ${stateText} AI context`, null, {
        id: message.id,
        type: message.type
    });
}

function addMonitorLog(level, event, message, source = null, meta = null, timestamp = Date.now()) {
    transcriptionManager.addMonitorLog(level, event, message, source, meta, timestamp);
}

function flushAllFinalTranscripts(reason = 'flush-all') {
    transcriptionManager.flushAllFinalTranscripts(reason);
}

function setSourceSelected(source, enabled) {
    return transcriptionManager.setSourceSelected(source, enabled);
}

async function toggleMasterTranscription() {
    return transcriptionManager.toggleMasterTranscription();
}

// Screenshot functions
async function takeStealthScreenshot() {
    try {
        showFeedback('Taking screenshot...', 'info');
        await window.electronAPI.takeStealthScreenshot();
    } catch (error) {
        console.error('Screenshot error:', error);
        showFeedback('Screenshot failed', 'error');
    }
}

function buildAskAiContextPayload() {
    const bundle = buildFilteredAiContextBundle({ charBudget: AI_CONTEXT_CHAR_BUDGET, emitTruncationLog: true });
    return {
        mode: 'best-next-answer',
        contextString: bundle.contextString,
        transcriptContext: bundle.transcriptContext,
        sessionSummary: bundle.sessionSummary,
        enabledScreenshotIds: bundle.enabledScreenshotIds,
        screenshotCount: bundle.enabledScreenshotIds.length,
        oaModeEnabled: isOaModeEnabled()
    };
}

async function handleBtwDirectQuestion(text) {
    const rawText = String(text || '').trim();
    if (!rawText) return;

    if (!hasGeminiApiKeysConfigured) {
        showFeedback('AI provider not ready. Check Settings.', 'error');
        return;
    }

    if (!window.electronAPI?.answerQuestion) {
        showFeedback('Question answering feature not available', 'error');
        return;
    }

    // Support optional "/btw" prefix if typed, e.g. "/btw explain merge sort" -> "explain merge sort"
    const cleanQuestion = rawText.replace(/^\/btw\s*/i, '').trim() || rawText;

    // Unique action ID for parallel stream processing (runs concurrently without blocking askAi/screenAi locks)
    const actionId = `btw-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    addMonitorLog('info', 'btw-query-start', 'Processing parallel /btw question', 'user', {
        question: cleanQuestion.length > 50 ? `${cleanQuestion.slice(0, 50)}...` : cleanQuestion,
        actionId
    });
    showFeedback('Answering question in parallel (/btw)...', 'info');

    const stream = createStreamHandler(actionId);
    const heading = '**💬 /btw Quick Answer:**\n\n';
    stream.start(heading);

    try {
        const bundle = buildFilteredAiContextBundle({
            charBudget: AI_CONTEXT_CHAR_BUDGET,
            emitTruncationLog: false
        });

        const result = await window.electronAPI.answerQuestion({
            question: cleanQuestion,
            actionId,
            contextString: bundle?.contextString || ''
        });

        if (result?.success && result?.answer) {
            stream.finalize(`${heading}${result.answer}`);
            showFeedback('Answer ready', 'success');
        } else if (result?.answer) {
            stream.finalize(`${heading}${result.answer}`);
        } else {
            const errorMsg = result?.error || 'Failed to answer question';
            stream.finalize(`${heading}⚠️ ${errorMsg}`);
            showFeedback(errorMsg, 'error');
        }
    } catch (err) {
        console.error('Parallel /btw question error:', err);
        stream.finalize(`${heading}⚠️ ${err.message || 'Error occurred while answering'}`);
        showFeedback(err.message || 'Failed to answer question', 'error');
    } finally {
        stream.cleanup();
    }
}

async function askAiWithSessionContext({ silentOverlay = false } = {}) {
    if (!hasGeminiApiKeysConfigured) {
        showFeedback('AI provider not ready. Check Settings.', 'error');
        return;
    }

    if (!window.electronAPI?.askAiWithSessionContext) {
        showFeedback('Feature not available', 'error');
        return;
    }

    const payload = buildAskAiContextPayload();
    if (!payload.contextString && !payload.transcriptContext && payload.enabledScreenshotIds.length === 0) {
        if (!silentOverlay) {
            showFeedback('No transcript or screenshots available yet', 'error');
        }
        return;
    }

    await runAiActionWithLock('askAi', async () => {
        const stream = createStreamHandler('askAi');
        try {
            setAnalyzing(true);
            if (!silentOverlay) {
                showLoadingOverlay('Analyzing full session context...');
            } else {
                showFeedback('Evaluating question...', 'info');
                if (autoCopilotPill) {
                    autoCopilotPill.classList.add('evaluating');
                }
            }
            const heading = payload.enabledScreenshotIds && payload.enabledScreenshotIds.length > 0
                ? '**Best Next Answer (Transcript + Screen):**\n\n'
                : '**Best Next Answer:**\n\n';
            stream.start(heading);

            const result = await window.electronAPI.askAiWithSessionContext(payload);

            if (result?.success && result?.text) {
                stream.finalize(`${heading}${result.text}`);
                showFeedback('Answer ready', 'success');
            } else {
                throw new Error(result?.error || 'Ask AI failed');
            }
        } catch (error) {
            console.error('Ask AI error:', error);
            showFeedback('Ask AI failed', 'error');
            addChatMessage('system', `Error: ${error.message}`);
        } finally {
            stream.cleanup();
            setAnalyzing(false);
            hideLoadingOverlay();
            if (autoCopilotPill) {
                autoCopilotPill.classList.remove('evaluating');
            }
        }
    });
}

async function analyzeScreenshotsOnly() {
    if (!hasGeminiApiKeysConfigured) {
        showFeedback('AI provider not ready. Check Settings.', 'error');
        return;
    }

    const bundle = buildFilteredAiContextBundle({ charBudget: AI_CONTEXT_CHAR_BUDGET, emitTruncationLog: true });
    if (bundle.enabledScreenshotIds.length === 0) {
        showFeedback('No enabled screenshots to analyze', 'error');
        return;
    }

    await runAiActionWithLock('screenAi', async () => {
        const stream = createStreamHandler('screenAi');
        activeScreenAiStream = stream;
        try {
            setAnalyzing(true);
            showLoadingOverlay('Analyzing screenshots...');
            stream.start('');

            await window.electronAPI.analyzeStealthWithContext({
                contextString: bundle.contextString,
                enabledScreenshotIds: bundle.enabledScreenshotIds
            });
        } catch (error) {
            console.error('Analysis error:', error);
            showFeedback('Analysis failed', 'error');
            setAnalyzing(false);
            hideLoadingOverlay();
            // Clean up on error since onAnalysisResult may not fire
            stream.cleanup();
            activeScreenAiStream = null;
        }
        // Don't cleanup in finally - onAnalysisResult handles it for success path
        // This avoids a race where the invoke resolves before the event is delivered
    });
}

async function clearStealthData() {
    try {
        await window.electronAPI.clearStealth();
        if (window.electronAPI.clearConversationHistory) {
            await window.electronAPI.clearConversationHistory();
        }
        screenshotsCount = 0;
        messageStore.clear();
        chatMessagesArray = messageStore.getMessages();
        chatMessagesElement.innerHTML = '';
        updateUI();
        showFeedback('Cleared', 'success');
    } catch (error) {
        console.error('Clear error:', error);
        showFeedback('Clear failed', 'error');
    }
}

async function emergencyHide() {
    try {
        await window.electronAPI.emergencyHide();
        showEmergencyOverlay();
    } catch (error) {
        console.error('Emergency hide error:', error);
    }
}

function openCloseConfirmation() {
    if (!closeConfirmationDialog) {
        closeApplication();
        return;
    }

    isCloseConfirmationOpen = true;
    closeConfirmationDialog.classList.remove('hidden');
    confirmCloseBtn?.focus();
}

function closeCloseConfirmation() {
    if (!closeConfirmationDialog) {
        return;
    }

    isCloseConfirmationOpen = false;
    closeConfirmationDialog.classList.add('hidden');
    closeAppBtn?.focus();
}

async function closeApplication() {
    try {
        console.log('Closing application...');
        flushAllFinalTranscripts('app-close');
        await window.electronAPI.closeApp();
    } catch (error) {
        console.error('Close application error:', error);
    }
}

// NEW CLUELY-STYLE FEATURES

async function getResponseSuggestions() {
    if (!hasGeminiApiKeysConfigured) {
        showFeedback('AI provider not ready. Check Settings.', 'error');
        return;
    }

    if (!window.electronAPI || !window.electronAPI.suggestResponse) {
        showFeedback('Feature not available', 'error');
        return;
    }

    await runAiActionWithLock('suggest', async () => {
        const stream = createStreamHandler('suggest');
        try {
            showFeedback('Generating suggestions...', 'info');
            const bundle = buildFilteredAiContextBundle({ charBudget: AI_CONTEXT_CHAR_BUDGET, emitTruncationLog: true });
            const transcriptOnlyContext = String(bundle.transcriptContext || '').trim();
            if (!transcriptOnlyContext) {
                showFeedback('No enabled transcript context available for suggestions', 'error');
                return;
            }

            stream.start('\u{1F4A1} **What should I say?**\n\n');

            const result = await window.electronAPI.suggestResponse({
                context: bundle.sessionSummary || 'Current meeting conversation',
                contextString: transcriptOnlyContext
            });

            if (result.success && result.suggestions) {
                stream.finalize(`\u{1F4A1} **What should I say?**\n\n${result.suggestions}`);
                showFeedback('Suggestions generated', 'success');
            } else {
                throw new Error(result.error || 'Failed to generate suggestions');
            }
        } catch (error) {
            console.error('Error getting suggestions:', error);
            showFeedback('Failed to generate suggestions', 'error');
            addChatMessage('system', `Error: ${error.message}`);
        } finally {
            stream.cleanup();
        }
    });
}

async function generateMeetingNotes() {
    if (!hasGeminiApiKeysConfigured) {
        showFeedback('AI provider not ready. Check Settings.', 'error');
        return;
    }

    if (!window.electronAPI || !window.electronAPI.generateMeetingNotes) {
        showFeedback('Feature not available', 'error');
        return;
    }

    await runAiActionWithLock('notes', async () => {
        const stream = createStreamHandler('notes');
        try {
            showFeedback('Generating meeting notes...', 'info');
            setAnalyzing(true);
            const bundle = buildFilteredAiContextBundle({ charBudget: AI_CONTEXT_CHAR_BUDGET, emitTruncationLog: true });
            if (!bundle.contextString) {
                showFeedback('No enabled context available for notes', 'error');
                return;
            }

            stream.start('\u{1F4DD} **Meeting Notes**\n\n');

            const result = await window.electronAPI.generateMeetingNotes({
                contextString: bundle.contextString
            });

            if (result.success && result.notes) {
                stream.finalize(`\u{1F4DD} **Meeting Notes**\n\n${result.notes}`);
                showFeedback('Meeting notes generated', 'success');
            } else {
                throw new Error(result.error || 'Failed to generate notes');
            }
        } catch (error) {
            console.error('Error generating notes:', error);
            showFeedback('Failed to generate notes', 'error');
            addChatMessage('system', `Error: ${error.message}`);
        } finally {
            stream.cleanup();
            setAnalyzing(false);
        }
    });
}

async function getConversationInsights() {
    if (!hasGeminiApiKeysConfigured) {
        showFeedback('AI provider not ready. Check Settings.', 'error');
        return;
    }

    if (!window.electronAPI || !window.electronAPI.getConversationInsights) {
        showFeedback('Feature not available', 'error');
        return;
    }

    await runAiActionWithLock('insights', async () => {
        const stream = createStreamHandler('insights');
        try {
            showFeedback('Analyzing conversation...', 'info');
            setAnalyzing(true);
            const bundle = buildFilteredAiContextBundle({ charBudget: AI_CONTEXT_CHAR_BUDGET, emitTruncationLog: true });
            if (!bundle.contextString) {
                showFeedback('No enabled context available for insights', 'error');
                return;
            }

            stream.start('\u{1F4CA} **Conversation Insights**\n\n');

            const result = await window.electronAPI.getConversationInsights({
                contextString: bundle.contextString
            });

            if (result.success && result.insights) {
                stream.finalize(`\u{1F4CA} **Conversation Insights**\n\n${result.insights}`);
                showFeedback('Insights generated', 'success');
            } else {
                throw new Error(result.error || 'Failed to get insights');
            }
        } catch (error) {
            console.error('Error getting insights:', error);
            showFeedback('Failed to get insights', 'error');
            addChatMessage('system', `Error: ${error.message}`);
        } finally {
            stream.cleanup();
            setAnalyzing(false);
        }
    });
}

// SETTINGS FUNCTIONS

async function openSettings() {
    await settingsPanelManager.openSettings();
}

function closeSettings() {
    settingsPanelManager.closeSettings();
}

async function saveSettings() {
    const result = await settingsPanelManager.saveSettings();
    if (result?.success && result?.settings) {
        applyApiKeyAvailabilityFromSettings(result.settings);
        updateUI();
    }
}

// UI Helper functions
function setAnalyzing(analyzing) {
    isAnalyzing = analyzing;
    updateUI();
}

function updateUI() {
    if (screenshotCount) {
        screenshotCount.textContent = screenshotsCount;
    }

    const aiBundle = buildFilteredAiContextBundle({
        charBudget: AI_CONTEXT_CHAR_BUDGET,
        emitTruncationLog: false
    });
    const hasTranscriptContext = aiBundle.transcriptContext.length > 0;
    const hasEnabledScreenshots = aiBundle.enabledScreenshotIds.length > 0;
    const hasAiContext = hasTranscriptContext || hasEnabledScreenshots || aiBundle.contextString.length > 0;
    const canRunAiActions = hasGeminiApiKeysConfigured;
    const canRunTranscription = hasAssemblyAiApiKeyConfigured;
    const askAiInFlight = isAiActionInFlight('askAi');
    const screenAiInFlight = isAiActionInFlight('screenAi');
    const suggestInFlight = isAiActionInFlight('suggest');
    const notesInFlight = isAiActionInFlight('notes');
    const insightsInFlight = isAiActionInFlight('insights');

    if (analyzeBtn) {
        analyzeBtn.disabled = isAnalyzing || askAiInFlight || !canRunAiActions || !hasAiContext;
    }

    if (screenAiBtn) {
        screenAiBtn.disabled = isAnalyzing || screenAiInFlight || !canRunAiActions || !hasEnabledScreenshots;
    }

    if (suggestBtn) {
        suggestBtn.disabled = isAnalyzing || suggestInFlight || !canRunAiActions || !hasTranscriptContext;
    }

    if (notesBtn) {
        notesBtn.disabled = isAnalyzing || notesInFlight || !canRunAiActions || !hasAiContext;
    }

    if (insightsBtn) {
        insightsBtn.disabled = isAnalyzing || insightsInFlight || !canRunAiActions || !hasAiContext;
    }

    const anyAiRunning = isAnalyzing || askAiInFlight || screenAiInFlight || suggestInFlight || notesInFlight || insightsInFlight;
    if (chatCancelBtn) {
        chatCancelBtn.classList.toggle('hidden', !anyAiRunning);
    }

    if (transcriptionToggle) {
        transcriptionToggle.disabled = false;
        transcriptionToggle.setAttribute('data-tooltip', hasAssemblyAiApiKeyConfigured
            ? 'Toggle live transcription (AssemblyAI Cloud STT)'
            : 'Toggle live transcription (Windows Native Speech Recognition — Free & Offline)');
        transcriptionToggle.removeAttribute('title');
    }

    if (sourceSystemToggle) {
        sourceSystemToggle.disabled = false;
        sourceSystemToggle.setAttribute('data-tooltip', hasAssemblyAiApiKeyConfigured
            ? 'Toggle Host (System) Audio capture'
            : 'Host Audio capture (Windows Audio / Loopback)');
        sourceSystemToggle.removeAttribute('title');
    }

    if (sourceMicToggle) {
        sourceMicToggle.disabled = false;
        sourceMicToggle.setAttribute('data-tooltip', hasAssemblyAiApiKeyConfigured
            ? 'Toggle Microphone Audio capture'
            : 'Microphone Audio capture (Windows Native Speech Recognition)');
        sourceMicToggle.removeAttribute('title');
    }
}

function showFeedback(message, type = 'info') {
    console.log(`Feedback (${type}):`, message);

    if (statusText) {
        statusText.textContent = message;
        statusText.className = `status-text ${type} show`;
        statusText.style.display = 'block';

        setTimeout(() => {
            statusText.classList.remove('show');
            setTimeout(() => {
                statusText.style.display = 'none';
            }, 300);
        }, 3000);
    }
}

function showLoadingOverlay(message = 'Analyzing screen...') {
    if (loadingOverlay) {
        // Update the loading text if custom message provided
        const loadingTextElement = loadingOverlay.querySelector('.loading-text');
        if (loadingTextElement) {
            loadingTextElement.textContent = message;
        }
        loadingOverlay.classList.remove('hidden');
    }
}

function hideLoadingOverlay() {
    if (loadingOverlay) {
        loadingOverlay.classList.add('hidden');
        // Reset to default text
        const loadingTextElement = loadingOverlay.querySelector('.loading-text');
        if (loadingTextElement) {
            loadingTextElement.textContent = 'Analyzing screen...';
        }
    }
}

async function cancelActiveAiRequest() {
    try {
        await window.electronAPI?.cancelAiRequest?.();
    } catch (_) {}
    hideLoadingOverlay();
    setAnalyzing(false);
    showFeedback('AI request cancelled', 'info');
}

function showEmergencyOverlay() {
    if (emergencyOverlay) {
        emergencyOverlay.classList.remove('hidden');
        setTimeout(() => {
            emergencyOverlay.classList.add('hidden');
        }, 2000);
    }
}

function hideResults() {
    if (resultsPanel) {
        resultsPanel.classList.add('hidden');
    }
}

async function writeTextToClipboard(text) {
    const value = String(text ?? '');

    if (window.electronAPI?.copyToClipboard) {
        try {
            const res = await window.electronAPI.copyToClipboard(value);
            if (res?.success) {
                return;
            }
        } catch (error) {
            console.warn('Electron IPC clipboard write failed, using fallback:', error);
        }
    }

    if (navigator?.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(value);
            return;
        } catch (error) {
            console.warn('Clipboard API denied, using fallback copy path:', error);
        }
    }

    const copyListener = (event) => {
        event.preventDefault();
        if (event.clipboardData) {
            event.clipboardData.setData('text/plain', value);
        }
    };

    document.addEventListener('copy', copyListener, true);
    try {
        const copiedViaEvent = document.execCommand('copy');
        if (copiedViaEvent) {
            return;
        }
    } finally {
        document.removeEventListener('copy', copyListener, true);
    }

    const temporaryInput = document.createElement('textarea');
    temporaryInput.value = value;
    temporaryInput.setAttribute('readonly', '');
    temporaryInput.style.position = 'fixed';
    temporaryInput.style.left = '-9999px';
    temporaryInput.style.top = '0';
    document.body.appendChild(temporaryInput);
    temporaryInput.select();

    const copiedViaSelection = document.execCommand('copy');
    document.body.removeChild(temporaryInput);

    if (!copiedViaSelection) {
        throw new Error('Clipboard write failed');
    }
}

const copyButtonResetTimers = new WeakMap();

function showCopyButtonFeedback(button, ok = true) {
    if (!button) return;
    const prevTimer = copyButtonResetTimers.get(button);
    if (prevTimer) {
        clearTimeout(prevTimer);
    }

    const labelEl = button.querySelector('.copy-btn-label') || button.querySelector('span');
    if (ok) {
        button.classList.add('copied');
        button.setAttribute('aria-label', 'Copied');
        if (labelEl) {
            labelEl.textContent = 'Copied';
        }
    } else {
        button.classList.remove('copied');
        button.setAttribute('aria-label', 'Copy failed');
        if (labelEl) {
            labelEl.textContent = 'Failed';
        }
    }

    const timer = setTimeout(() => {
        button.classList.remove('copied');
        button.setAttribute('aria-label', 'Copy message');
        if (labelEl) {
            labelEl.textContent = 'Copy';
        }
        copyButtonResetTimers.delete(button);
    }, 1500);
    copyButtonResetTimers.set(button, timer);
}

function stripModelAttribution(text) {
    return String(text ?? '')
        .replace(/\r?\n\r?\n?---\r?\n\*Model:[^\r\n]*\*\s*$/i, '')
        .replace(/\r?\n?\*Model:[^\r\n]*\*\s*$/i, '')
        .trim();
}

async function copyChatMessageById(messageId, copyButton = null) {
    const message = messageStore.findById(messageId);
    const rawContent = String(message?.content || '');
    const content = message?.type === 'ai-response'
        ? stripModelAttribution(rawContent)
        : rawContent.trim();
    const targetButton = copyButton || chatMessagesElement?.querySelector?.(`.message-copy-btn[data-message-id="${messageId}"]`) || null;

    if (!content.trim()) {
        showFeedback('Nothing to copy', 'error');
        return;
    }

    try {
        await writeTextToClipboard(content);
        showCopyButtonFeedback(targetButton, true);
        showFeedback('Message copied', 'success');
    } catch (error) {
        console.error('Message copy error:', error);
        showCopyButtonFeedback(targetButton, false);
        showFeedback('Copy failed', 'error');
    }
}

// Chat message management
function addChatMessage(type, content, options = {}) {
    return chatUiManager.addChatMessage(type, content, options);
}

function autoResizeManualInput() {
    chatUiManager.autoResizeManualInput();
}

function updateManualComposerState() {
    chatUiManager.updateManualComposerState();
}

function submitManualContextMessage() {
    chatUiManager.submitManualContextMessage();
}

// Timer
function startTimer() {
    const timerElement = document.querySelector('.timer');
    if (!timerElement) return;

    timerInterval = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startTime) / 1000);
        const minutes = Math.floor(elapsed / 60).toString().padStart(2, '0');
        const seconds = (elapsed % 60).toString().padStart(2, '0');
        timerElement.textContent = `${minutes}:${seconds}`;
    }, 1000);
}

// Event listeners
function setupEventListeners() {
    if (cancelAiBtn) cancelAiBtn.addEventListener('click', cancelActiveAiRequest);
    if (chatCancelBtn) chatCancelBtn.addEventListener('click', cancelActiveAiRequest);
    setupEventListenersModule({
        windowApi: window.electronAPI,
        screenshotBtn,
        analyzeBtn,
        screenAiBtn,
        clearBtn,
        hideBtn,
        chatManualSend,
        chatManualInput,
        closeResultsBtn,
        transcriptionToggle,
        sourceSystemToggle,
        sourceMicToggle,
        closeAppBtn,
        cancelCloseBtn,
        confirmCloseBtn,
        closeConfirmationDialog,
        chatMessagesElement,
        suggestBtn,
        notesBtn,
        insightsBtn,
        themeToggleBtn,
        settingsBtn,
        closeSettingsBtn,
        saveSettingsBtn,
        settingWindowOpacity,
        selectedSources,
        isCloseConfirmationOpen: () => isCloseConfirmationOpen,
        isShortcutPressed,
        updateWindowOpacityValueLabel,
        takeStealthScreenshot,
        askAiWithSessionContext,
        analyzeScreenshotsOnly,
        clearStealthData,
        emergencyHide,
        writeTextToClipboard,
        copyChatMessageById,
        submitManualContextMessage,
        autoResizeManualInput,
        updateManualComposerState,
        hideResults,
        toggleMasterTranscription,
        addMonitorLog,
        setSourceSelected,
        openCloseConfirmation,
        closeCloseConfirmation,
        closeApplication,
        toggleChatMessageInclusion,
        getResponseSuggestions,
        generateMeetingNotes,
        getConversationInsights,
        toggleThemeMode,
        openSettings,
        closeSettings,
        saveSettings
    });
}

// IPC listeners
function setupIpcListeners() {
    setupIpcListenersModule({
        windowApi: window.electronAPI,
        setScreenshotsCount: (nextCount) => {
            screenshotsCount = nextCount;
        },
        updateUi: updateUI,
        addChatMessage,
        setAnalyzing,
        showLoadingOverlay,
        hideLoadingOverlay,
        showFeedback,
        showEmergencyOverlay,
        transcriptionManager,
        toggleMasterTranscription,
        askAiWithSessionContext,
        isAskAiShortcutEnabled: () => Boolean(analyzeBtn && !analyzeBtn.disabled),
        analyzeScreenshotsOnly,
        isScreenAiShortcutEnabled: () => Boolean(screenAiBtn && !screenAiBtn.disabled),
        addMonitorLog,
        getActiveScreenAiStream: () => activeScreenAiStream,
        clearActiveScreenAiStream: () => {
            if (activeScreenAiStream) {
                activeScreenAiStream.cleanup();
                activeScreenAiStream = null;
            }
        }
    });
}

// Initialize on load
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}





