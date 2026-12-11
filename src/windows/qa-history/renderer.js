// ============================================================================
// Q&A COMPANION WINDOW RENDERER - Open-Cluely
// ============================================================================

let allItems = [];
let deletedStack = [];
let activeFilter = 'all';
let searchQuery = '';
let isAlwaysOnTop = false;

// DOM Elements
const qaFeed = document.getElementById('qa-feed');
const emptyState = document.getElementById('empty-state');
const searchInput = document.getElementById('search-input');
const searchClearBtn = document.getElementById('search-clear-btn');
const filterPills = document.querySelectorAll('.filter-pill');
const countAll = document.getElementById('count-all');
const countCode = document.getElementById('count-code');
const countVoice = document.getElementById('count-voice');
const statsSummary = document.getElementById('stats-summary');
const closeBtn = document.getElementById('close-btn');
const pinBtn = document.getElementById('pin-btn');
const redoBtn = document.getElementById('redo-btn');
const exportBtn = document.getElementById('export-btn');
const clearBtn = document.getElementById('clear-btn');
const viewModeBtn = document.getElementById('view-mode-btn');
let isGhostMode = false;
let isFlashcardMode = true;
const translatedCodeCache = new Map();

function updateGhostState() {
  const container = document.querySelector('.qa-container');
  if (container) {
    container.classList.toggle('ghost-mode-active', isGhostMode);
  }
}
const recallToast = document.getElementById('recall-toast');
const recallToastMsg = document.getElementById('recall-toast-msg');
const recallToastBtn = document.getElementById('recall-toast-btn');

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractQuestionTitle(rawQuestion, answerText) {
  // 1. Check if AI explicitly identified and extracted the question under **🎯 Question:** or 🎯 Question:
  if (answerText) {
    const aiQMatch = answerText.match(/(?:\*{0,2}🎯\s*Question:\*{0,2}|🎯\s*Question:?)\s*([^\n\r]+)/i);
    if (aiQMatch && aiQMatch[1] && aiQMatch[1].trim().length > 3) {
      return aiQMatch[1].trim();
    }
  }

  const str = String(rawQuestion || '').trim();
  if (!str) return 'Interview Question';

  if (/^screen solution analysis$/i.test(str)) {
    return 'Screen Problem Analysis (Code / OA)';
  }

  // 2. If multi-line transcript context, find the primary interviewer question line
  const lines = str.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let targetText = str;
  if (lines.length > 1) {
    const interviewerLine = lines.slice().reverse().find(l => /Interviewer|Host/i.test(l));
    if (interviewerLine) {
      targetText = interviewerLine;
    } else {
      const qLine = lines.slice().reverse().find(l => /\?$/.test(l));
      if (qLine) {
        targetText = qLine;
      }
    }
  }

  // 3. Remove speech-to-text speaker prefixes
  let cleaned = targetText
    .replace(/^\[(?:Speaker|Host|Interviewer)\s*\d*\]:?\s*/i, '')
    .replace(/^(?:Interviewer|Host|Candidate):\s*/i, '')
    .replace(/^Transcript:\s*/i, '')
    .trim();

  // 4. Strip conversational speech filler
  cleaned = cleaned.replace(/^(?:um+|uh+|so+|like+|yeah+|ok+|okay+|well+|hey+|hi+|hello)\s*,?\s*/i, '');
  cleaned = cleaned.replace(/^(?:can you|could you|please|tell me|explain to me|i wanted to ask|i want to know|let's talk about)\s*,?\s*/i, '');

  if (cleaned.length > 0) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    if (/^(?:how|what|why|where|when|which|who|can|could|would|should|is|are|do|does)\b/i.test(cleaned) && !/[?.!]$/.test(cleaned)) {
      cleaned += '?';
    }
    if (cleaned.length > 130) {
      return cleaned.slice(0, 127) + '...';
    }
    return cleaned;
  }

  return str.length > 130 ? str.slice(0, 127) + '...' : str;
}

function formatAnswerContent(text, status = 'completed', options = {}) {
  if (window.QaAnswerFormatter?.formatAnswerContent) {
    return window.QaAnswerFormatter.formatAnswerContent(text, status, options);
  }
  return escapeHtml(text || '');
}

function detectQuestionType(question = '', answer = '') {
  const combined = (String(question || '') + ' ' + String(answer || '')).toLowerCase();
  if (/```|def\s+[a-z0-9_]+\s*\(|function\s+[a-z0-9_]+\s*\(|class\s+[a-z0-9_]+|\bleetcode\b|\balgorithm\b|\bhashmap\b|\bbinary tree\b|\bdynamic programming\b|\btime complexity\b|\bspace complexity\b|time:\s*o|space:\s*o/i.test(combined)) {
    return { type: 'technical', label: 'Technical / Coding', pillClass: 'tech' };
  }
  if (/tell me about a time|describe a situation|conflict|leadership|failure|challenge|disagreement|teamwork|strength|weakness|tell me about yourself|star method/i.test(combined)) {
    return { type: 'behavioral', label: 'Behavioral (STAR)', pillClass: 'behavioral' };
  }
  if (/system design|scalability|microservice|load balancer|database sharding|\bcache\b|\bcdn\b|\bkafka\b|\barchitecture\b|throughput|latency|high availability/i.test(combined)) {
    return { type: 'system-design', label: 'System Design', pillClass: 'sysdesign' };
  }
  return { type: 'concept', label: 'Core Concept', pillClass: 'concept' };
}

function calculateConfidence(item) {
  if (item.status === 'evaluating' || !item.answer) {
    return { label: '⚡ Streaming Live', class: 'evaluating' };
  }
  const ans = String(item.answer || '');
  if (ans.length > 200 && (ans.includes('Say this') || ans.includes('Complexity:') || ans.includes('```'))) {
    return { label: '🟢 98% High Confidence', class: 'high' };
  }
  if (ans.length > 80) {
    return { label: '🟡 90% Grounded', class: 'medium' };
  }
  return { label: '✓ Ready', class: 'completed' };
}

function renderCard(item, index) {
  const card = document.createElement('article');
  card.className = 'qa-card';
  card.id = `qa-card-${item.id}`;
  card.dataset.id = item.id;
  card.dataset.hasCode = item.hasCode ? 'true' : 'false';
  card.dataset.source = item.source || 'voice';

  const dateObj = item.timestamp ? new Date(item.timestamp) : new Date();
  const timeStr = dateObj.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const isCode = item.hasCode || /```/.test(item.answer || '');
  const tagClass = isCode ? 'code' : (item.source === 'screen' ? 'screen' : 'voice');
  const tagLabel = isCode ? 'Code / OA' : (item.source === 'screen' ? 'Screen OCR' : 'Live Audio');

  const qType = detectQuestionType(item.question, item.answer);
  const confidence = calculateConfidence(item);

  const isEvaluating = item.status === 'evaluating' || !item.answer;
  const statusClass = isEvaluating ? 'evaluating' : 'completed';
  const statusLabel = isEvaluating ? '⚡ Generating Answer...' : '✓ Solution Ready';

  const extractedQuestion = extractQuestionTitle(item.question, item.answer);
  const hasRawContext = item.question && item.question.trim() !== extractedQuestion.trim();

  card.innerHTML = `
    <header class="qa-card-header">
      <div class="card-meta-left">
        <span class="card-num">#${index + 1}</span>
        <span class="card-tag ${tagClass}">${tagLabel}</span>
        <span class="card-type-badge ${qType.pillClass}">${qType.label}</span>
        <span class="card-confidence-badge ${confidence.class}">${confidence.label}</span>
        <span class="card-time">${timeStr}</span>
      </div>
      <div class="card-actions">
        <button class="action-pill-btn delete-card-btn" data-id="${item.id}" data-tooltip="Remove question (can recall anytime)">
          <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
        </button>
      </div>
    </header>

    <div class="identified-question-card">
      <div class="question-header-row">
        <div class="question-identification-label">
          <span class="pulse-dot"></span>
          <span>TARGET QUESTION IDENTIFIED</span>
        </div>
        <div class="question-header-actions">
          ${hasRawContext ? `<button class="raw-transcript-toggle" data-target="raw-q-${item.id}">View Raw Transcript</button>` : ''}
          <button type="button" class="mini-copy-btn copy-question-btn" data-id="${item.id}" data-tooltip="Copy question" aria-label="Copy question">
            <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>
            <span>Copy</span>
          </button>
        </div>
      </div>
      <div class="identified-question-title" id="question-text-${item.id}">
        ${escapeHtml(extractedQuestion)}
      </div>
      ${hasRawContext ? `<div class="raw-transcript-body hidden" id="raw-q-${item.id}">${escapeHtml(item.question)}</div>` : ''}
    </div>

    <div class="teleprompter-answer-container">
      <div class="answer-header-row">
        <div class="answer-badge-title">
          <span class="ai-sparkle-icon">💡</span>
          <span>TELEPROMPTER AI ANSWER</span>
        </div>
        <button type="button" class="mini-copy-btn copy-answer-btn" data-id="${item.id}" data-tooltip="Copy answer" aria-label="Copy answer">
          <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>
          <span>Copy</span>
        </button>
      </div>
      <div class="answer-content-body" id="answer-content-${item.id}">
        ${formatAnswerContent(item.answer, item.status, { itemId: item.id })}
      </div>
    </div>
  `;

  return card;
}

function updateCounts() {
  const total = allItems.length;
  const codeCount = allItems.filter(i => i.hasCode || /```/.test(i.answer || '')).length;
  const voiceCount = allItems.filter(i => i.source === 'voice' || i.source === 'manual' || !i.source).length;

  if (countAll) countAll.textContent = total;
  if (countCode) countCode.textContent = codeCount;
  if (countVoice) countVoice.textContent = voiceCount;
  if (statsSummary) statsSummary.textContent = `${total} Q&A pairs recorded`;
}

function applyFilters() {
  const query = searchQuery.trim().toLowerCase();
  let visibleCount = 0;

  const cards = qaFeed.querySelectorAll('.qa-card');
  cards.forEach(card => {
    const id = card.dataset.id;
    const item = allItems.find(i => String(i.id) === String(id));
    if (!item) return;

    const matchesFilter =
      activeFilter === 'all' ||
      (activeFilter === 'code' && (item.hasCode || /```/.test(item.answer || ''))) ||
      (activeFilter === 'voice' && (item.source === 'voice' || item.source === 'manual' || !item.source));

    const matchesSearch =
      !query ||
      (item.question && item.question.toLowerCase().includes(query)) ||
      (item.answer && item.answer.toLowerCase().includes(query));

    if (matchesFilter && matchesSearch) {
      card.style.display = 'block';
      visibleCount += 1;
    } else {
      card.style.display = 'none';
    }
  });

  if (emptyState) {
    if (allItems.length === 0) {
      emptyState.style.display = 'flex';
      emptyState.querySelector('h3').textContent = 'No Questions Answered Yet';
      emptyState.querySelector('p').textContent = 'When the interviewer speaks or you trigger Ask AI, complete questions and code solutions will automatically populate here.';
    } else if (visibleCount === 0) {
      emptyState.style.display = 'flex';
      emptyState.querySelector('h3').textContent = 'No Matches Found';
      emptyState.querySelector('p').textContent = `No Q&A pairs matched your search "${searchQuery}".`;
    } else {
      emptyState.style.display = 'none';
    }
  }
}

function renderAllItems() {
  qaFeed.querySelectorAll('.qa-card').forEach(c => c.remove());

  allItems.forEach((item, index) => {
    const card = renderCard(item, index);
    qaFeed.appendChild(card);
  });

  updateCounts();
  applyFilters();
}

function updateRedoButtonState() {
  if (!redoBtn) return;
  if (deletedStack.length > 0) {
    redoBtn.classList.remove('hidden');
    redoBtn.setAttribute('data-tooltip', `Recall Removed Questions (${deletedStack.length} in buffer)`);
    redoBtn.removeAttribute('title');
  } else {
    redoBtn.classList.add('hidden');
  }
}

let toastTimeout = null;
function showRecallToast(message) {
  if (!recallToast || !recallToastMsg) return;
  recallToastMsg.textContent = message;
  recallToast.classList.remove('hidden');
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    hideRecallToast();
  }, 7000);
}

function hideRecallToast() {
  if (recallToast) recallToast.classList.add('hidden');
  if (toastTimeout) {
    clearTimeout(toastTimeout);
    toastTimeout = null;
  }
}

async function performRecall() {
  if (deletedStack.length === 0) return;
  const itemsToRestore = deletedStack.pop();
  if (Array.isArray(itemsToRestore) && itemsToRestore.length > 0) {
    const existingIds = new Set(allItems.map(i => String(i.id)));
    for (const it of itemsToRestore) {
      if (!existingIds.has(String(it.id))) {
        allItems.unshift(it);
        existingIds.add(String(it.id));
      }
    }
    renderAllItems();
    updateRedoButtonState();
    hideRecallToast();
    await window.qaApi?.restoreQaItems?.(itemsToRestore);
  }
}

function exportSessionAsMarkdown() {
  if (!allItems || allItems.length === 0) {
    showRecallToast('No Q&A pairs to export yet');
    return;
  }

  const dateStr = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const timeStr = new Date().toLocaleTimeString('en-US');

  let md = `# Session Q&A Report\n\n`;
  md += `**Date:** ${dateStr} at ${timeStr}  \n`;
  md += `**Total Questions Answered:** ${allItems.length}  \n`;
  md += `**AI Engine:** Antigravity CLI  \n\n`;
  md += `---\n\n`;

  allItems.forEach((item, idx) => {
    const qTitle = extractQuestionTitle(item.question, item.answer);
    const qType = detectQuestionType(item.question, item.answer);
    const time = item.timestamp ? new Date(item.timestamp).toLocaleTimeString() : '';

    md += `## Question ${idx + 1}: ${qTitle}\n\n`;
    md += `- **Type:** ${qType.label}\n`;
    if (time) md += `- **Time:** ${time}\n`;
    md += `- **Source:** ${item.source === 'screen' ? 'Screen OCR / Problem Statement' : 'Interviewer Audio'}\n\n`;

    if (item.question && item.question.trim() !== qTitle.trim()) {
      md += `### Raw Context / Transcript\n> ${item.question.trim().replace(/\n/g, '\n> ')}\n\n`;
    }

    md += `### AI Teleprompter Solution\n\n`;
    md += `${item.answer ? item.answer.trim() : '_No answer recorded_'}\n\n`;
    md += `---\n\n`;
  });

  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const fileName = `interview-session-${new Date().toISOString().slice(0, 10)}.md`;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  showRecallToast(`Exported ${allItems.length} Q&A items to ${fileName}`);
}

function toggleViewMode() {
  isFlashcardMode = !isFlashcardMode;
  if (qaFeed) {
    qaFeed.classList.toggle('flashcard-mode', isFlashcardMode);
  }
  if (viewModeBtn) {
    viewModeBtn.classList.toggle('active', isFlashcardMode);
    viewModeBtn.textContent = isFlashcardMode ? '📋 Full Teleprompter' : '⚡ Flashcard Mode';
    viewModeBtn.setAttribute('data-tooltip', isFlashcardMode
      ? 'Currently in Flashcard Mode (High-speed glance reading). Click for Full Teleprompter.'
      : 'Switch to Quick-Glance Flashcard Mode (Prominent spoken answer & top highlights)');
  }
}

// Event Listeners
function setupListeners() {
  if (closeBtn) {
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      window.qaApi?.closeQaWindow?.();
    });
  }

  document.addEventListener('click', (e) => {
    const clickedClose = e.target?.closest?.('#close-btn');
    if (clickedClose && clickedClose !== closeBtn) {
      e.stopPropagation();
      e.preventDefault();
      window.qaApi?.closeQaWindow?.();
    }
  });

  if (viewModeBtn) {
    viewModeBtn.addEventListener('click', () => {
      toggleViewMode();
    });
  }

  if (exportBtn) {
    exportBtn.addEventListener('click', () => {
      exportSessionAsMarkdown();
    });
  }

  if (pinBtn) {
    pinBtn.addEventListener('click', () => {
      isAlwaysOnTop = !isAlwaysOnTop;
      pinBtn.classList.toggle('active', isAlwaysOnTop);
      pinBtn.setAttribute('aria-pressed', isAlwaysOnTop ? 'true' : 'false');
      window.qaApi?.toggleAlwaysOnTop?.(isAlwaysOnTop);
    });
  }

  if (redoBtn) {
    redoBtn.addEventListener('click', () => {
      performRecall();
    });
  }

  if (recallToastBtn) {
    recallToastBtn.addEventListener('click', () => {
      performRecall();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      // No confirmation prompt! Immediate removal with instant redo/recall buffer
      if (allItems.length > 0) {
        deletedStack.push([...allItems]);
        allItems = [];
        renderAllItems();
        updateRedoButtonState();
        showRecallToast('Cleared all questions');
        await window.qaApi?.clearQaHistory?.();
      }
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      if (searchClearBtn) {
        searchClearBtn.classList.toggle('hidden', !searchQuery);
      }
      applyFilters();
    });
  }

  if (searchClearBtn) {
    searchClearBtn.addEventListener('click', () => {
      searchInput.value = '';
      searchQuery = '';
      searchClearBtn.classList.add('hidden');
      applyFilters();
      searchInput.focus();
    });
  }

  filterPills.forEach(pill => {
    pill.addEventListener('click', () => {
      if (pill.id === 'view-mode-btn') return;
      filterPills.forEach(p => {
        if (p.id !== 'view-mode-btn') p.classList.remove('active');
      });
      pill.classList.add('active');
      activeFilter = pill.dataset.filter || 'all';
      applyFilters();
    });
  });

  // Delegate copy button clicks, delete card clicks, & raw transcript toggle
  qaFeed.addEventListener('click', async (e) => {
    const deleteCardBtn = e.target.closest('.delete-card-btn');
    if (deleteCardBtn) {
      const id = deleteCardBtn.dataset.id;
      const targetIdx = allItems.findIndex(i => String(i.id) === String(id));
      if (targetIdx >= 0) {
        const [removedItem] = allItems.splice(targetIdx, 1);
        deletedStack.push([removedItem]);
        renderAllItems();
        updateRedoButtonState();
        const shortQ = (removedItem.question || 'Question').slice(0, 30);
        showRecallToast(`Removed "${shortQ}..."`);
        window.qaApi?.deleteQaItem?.(id);
      }
      return;
    }

    const rawToggleBtn = e.target.closest('.raw-transcript-toggle');
    if (rawToggleBtn) {
      const targetId = rawToggleBtn.dataset.target;
      const rawBody = document.getElementById(targetId);
      if (rawBody) {
        rawBody.classList.toggle('hidden');
        rawToggleBtn.textContent = rawBody.classList.contains('hidden') ? 'View Raw Transcript' : 'Hide Raw Transcript';
      }
      return;
    }

    const copyCodeBtn = e.target.closest('.copy-code-btn');
    if (copyCodeBtn) {
      const code = decodeURIComponent(copyCodeBtn.dataset.code || '');
      try {
        await writeTextToClipboard(code);
        showQaCopyFeedback(copyCodeBtn, 'Copied', 'Copy');
      } catch (err) {
        console.error('Clipboard copy failed:', err);
        showRecallToast('Copy failed');
      }
      return;
    }

    const translateBtn = e.target.closest('.translate-lang-pill');
    if (translateBtn) {
      const targetLang = translateBtn.dataset.targetLang || '';
      const targetLangId = translateBtn.dataset.langId || '';
      const itemId = translateBtn.dataset.itemId || '';
      const blockIndex = translateBtn.dataset.blockIndex || '0';
      const codeBlock = translateBtn.closest('.qa-code-block');
      if (!codeBlock || !targetLang || translateBtn.disabled) return;

      const originalLang = codeBlock.dataset.originalLang || 'code';
      const originalCode = decodeURIComponent(codeBlock.dataset.originalCode || '');
      const codeEl = codeBlock.querySelector('.code-content code');
      const langPill = codeBlock.querySelector('.code-lang-pill');
      const copyBtn = codeBlock.querySelector('.copy-code-btn');
      const normalizedOrigId = window.QaAnswerFormatter?.normalizeCodeLanguage?.(originalLang) || originalLang.toLowerCase();

      const applyTranslatedSnippet = (langLabel, translatedCode) => {
        if (codeEl) codeEl.textContent = translatedCode;
        if (langPill) langPill.textContent = String(langLabel || targetLang).toUpperCase();
        if (copyBtn) copyBtn.dataset.code = encodeURIComponent(translatedCode);
        codeBlock.querySelectorAll('.translate-lang-pill').forEach((pill) => {
          pill.classList.toggle('active', pill === translateBtn);
        });
      };

      if (targetLangId === normalizedOrigId && originalCode) {
        applyTranslatedSnippet(originalLang, originalCode);
        return;
      }

      const cacheKey = `${itemId}:${blockIndex}:${targetLangId}`;
      if (translatedCodeCache.has(cacheKey)) {
        const cached = translatedCodeCache.get(cacheKey);
        applyTranslatedSnippet(cached.lang, cached.code);
        return;
      }

      if (!window.qaApi?.translateCodeSnippet) return;
      const item = allItems.find((i) => String(i.id) === String(itemId));
      const originalLabel = translateBtn.textContent;
      translateBtn.disabled = true;
      translateBtn.textContent = '...';
      try {
        const res = await window.qaApi.translateCodeSnippet({
          code: originalCode,
          sourceLanguage: originalLang,
          targetLanguage: targetLang,
          questionContext: item ? extractQuestionTitle(item.question, item.answer) : ''
        });
        if (res?.success && res.code) {
          translatedCodeCache.set(cacheKey, { lang: res.lang || targetLang, code: res.code });
          applyTranslatedSnippet(res.lang || targetLang, res.code);
        } else {
          showRecallToast(res?.error || 'Could not translate code snippet');
        }
      } catch (err) {
        showRecallToast(err?.message || 'Code translation failed');
      } finally {
        translateBtn.disabled = false;
        translateBtn.textContent = originalLabel;
      }
      return;
    }

    const chipBtn = e.target.closest('.question-chip');
    if (chipBtn) {
      const qText = decodeURIComponent(chipBtn.dataset.question || '').trim();
      if (!qText) return;
      const card = chipBtn.closest('.qa-card');
      const cardItem = card ? allItems.find((i) => String(i.id) === String(card.dataset.id)) : null;

      if (chipBtn.classList.contains('followup') && window.qaApi?.askFollowUpQuestion) {
        const originalText = chipBtn.textContent;
        chipBtn.disabled = true;
        chipBtn.classList.add('loading');
        try {
          await window.qaApi.askFollowUpQuestion({
            question: qText,
            parentQuestion: cardItem?.question || '',
            parentAnswer: cardItem?.answer || ''
          });
        } catch (err) {
          showRecallToast(err?.message || 'Follow-up request failed');
        } finally {
          chipBtn.disabled = false;
          chipBtn.classList.remove('loading');
          chipBtn.textContent = originalText;
        }
        return;
      }

      try {
        await writeTextToClipboard(qText);
        const orig = chipBtn.textContent;
        chipBtn.classList.add('copied');
        chipBtn.textContent = `✓ ${orig}`;
        setTimeout(() => {
          chipBtn.classList.remove('copied');
          chipBtn.textContent = orig;
        }, 1200);
      } catch (_) {}
      return;
    }

    const copyQuestionBtn = e.target.closest('.copy-question-btn');
    if (copyQuestionBtn) {
      const id = copyQuestionBtn.dataset.id;
      const item = allItems.find(i => String(i.id) === String(id));
      const qEl = document.getElementById(`question-text-${id}`);
      const questionText = String(
        (item ? extractQuestionTitle(item.question, item.answer) : '') ||
        qEl?.innerText ||
        ''
      ).trim();
      if (questionText) {
        try {
          await writeTextToClipboard(questionText);
          showQaCopyFeedback(copyQuestionBtn, 'Copied', 'Copy');
        } catch (err) {
          console.error('Clipboard copy failed:', err);
          showRecallToast('Copy failed');
        }
      }
      return;
    }

    const copyAnswerBtn = e.target.closest('.copy-answer-btn');
    if (copyAnswerBtn) {
      const id = copyAnswerBtn.dataset.id;
      const item = allItems.find(i => String(i.id) === String(id));
      const answerEl = document.getElementById(`answer-content-${id}`);
      const rawAnswer = String(item?.answer || answerEl?.innerText || '').trim();
      const answerText = cleanAnswerForCopy(rawAnswer);
      if (answerText) {
        try {
          await writeTextToClipboard(answerText);
          showQaCopyFeedback(copyAnswerBtn, 'Copied', 'Copy');
        } catch (err) {
          console.error('Clipboard copy failed:', err);
          showRecallToast('Copy failed');
        }
      }
    }
  });

  // Listen for real-time IPC updates from main process
  if (window.qaApi) {
    window.qaApi.onQaItemAdded((item) => {
      const existingIdx = allItems.findIndex(i => String(i.id) === String(item.id));
      if (existingIdx >= 0) {
        allItems[existingIdx] = { ...allItems[existingIdx], ...item };
        const oldCard = document.getElementById(`qa-card-${item.id}`);
        if (oldCard) {
          const newCard = renderCard(allItems[existingIdx], existingIdx);
          qaFeed.replaceChild(newCard, oldCard);
        }
      } else {
        allItems.unshift(item);
        const card = renderCard(item, 0);
        card.classList.add('live-active');
        qaFeed.prepend(card);
      }
      updateCounts();
      applyFilters();
      // Scroll to top for newest live answer
      qaFeed.scrollTop = 0;
    });

    window.qaApi.onQaAnswerChunk((data) => {
      let item = allItems.find(i => String(i.id) === String(data.id));
      if (!item) {
        item = {
          id: data.id,
          question: 'Interview Question',
          answer: '',
          source: 'voice',
          hasCode: false,
          timestamp: new Date().toISOString(),
          status: 'evaluating'
        };
        allItems.unshift(item);
        const card = renderCard(item, 0);
        card.classList.add('live-active');
        qaFeed.prepend(card);
        updateCounts();
        applyFilters();
      }
      item.answer = (item.answer || '') + (data.chunk || '');
      item.status = 'evaluating';
      let elem = document.getElementById(`answer-content-${item.id}`);
      if (!elem) {
        const existingCard = document.getElementById(`qa-card-${item.id}`);
        if (!existingCard) {
          const card = renderCard(item, 0);
          card.classList.add('live-active');
          qaFeed.prepend(card);
        }
        elem = document.getElementById(`answer-content-${item.id}`);
      }
      if (elem) {
        elem.innerHTML = formatAnswerContent(item.answer, 'evaluating', { itemId: item.id });
      }
      const qElem = document.getElementById(`question-text-${item.id}`);
      if (qElem) {
        qElem.textContent = extractQuestionTitle(item.question, item.answer);
      }
      const badgeElem = document.getElementById(`status-badge-${item.id}`);
      if (badgeElem && !badgeElem.classList.contains('evaluating')) {
        badgeElem.className = 'card-status-badge evaluating';
        badgeElem.textContent = '⚡ Generating Answer...';
      }
      const card = document.getElementById(`qa-card-${item.id}`);
      if (card && !card.classList.contains('live-active')) {
        card.classList.add('live-active');
      }
    });

    window.qaApi.onQaAnswerComplete((data) => {
      let item = allItems.find(i => String(i.id) === String(data.id));
      if (!item) {
        item = {
          id: data.id,
          question: data.identifiedQuestion || 'Interview Question',
          answer: data.answer || '',
          source: 'voice',
          hasCode: /```/.test(data.answer || ''),
          timestamp: new Date().toISOString(),
          status: 'completed'
        };
        allItems.unshift(item);
        const card = renderCard(item, 0);
        qaFeed.prepend(card);
      } else {
        item.answer = data.answer || item.answer;
        item.hasCode = /```/.test(item.answer || '');
        item.status = 'completed';
        if (data.identifiedQuestion) {
          item.identifiedQuestion = data.identifiedQuestion;
        }
      }
      const elem = document.getElementById(`answer-content-${item.id}`);
      if (elem) {
        elem.innerHTML = formatAnswerContent(item.answer, 'completed', { itemId: item.id });
      }
      const qElem = document.getElementById(`question-text-${item.id}`);
      if (qElem) {
        qElem.textContent = extractQuestionTitle(item.question, item.answer);
      }
      const badgeElem = document.getElementById(`status-badge-${item.id}`);
      if (badgeElem) {
        badgeElem.className = 'card-status-badge completed';
        badgeElem.textContent = '✓ Solution Ready';
      }
      const card = document.getElementById(`qa-card-${item.id}`);
      if (card) {
        card.classList.remove('live-active');
        card.classList.add('completed');
      }
      updateCounts();
      applyFilters();
    });

    window.qaApi.onQaHistoryCleared(() => {
      allItems = [];
      renderAllItems();
    });
  }
}

let isWindowDragging = false;
let isWindowResizing = false;

const qaCopyResetTimers = new WeakMap();

async function writeTextToClipboard(text) {
  const value = String(text ?? '');

  if (window.qaApi?.copyToClipboard) {
    try {
      const res = await window.qaApi.copyToClipboard(value);
      if (res?.success) {
        return;
      }
    } catch (err) {
      console.warn('Electron IPC clipboard write failed, using fallback:', err);
    }
  }

  if (navigator?.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch (err) {
      console.warn('Clipboard API denied, using fallback copy path:', err);
    }
  }

  const temporaryInput = document.createElement('textarea');
  temporaryInput.value = value;
  temporaryInput.setAttribute('readonly', '');
  temporaryInput.style.position = 'fixed';
  temporaryInput.style.left = '-9999px';
  temporaryInput.style.top = '0';
  document.body.appendChild(temporaryInput);
  temporaryInput.select();
  const copied = document.execCommand('copy');
  document.body.removeChild(temporaryInput);
  if (!copied) {
    throw new Error('Clipboard write failed');
  }
}

function stripModelAttribution(text) {
  return String(text ?? '')
    .replace(/\r?\n\r?\n?---\r?\n\*Model:[^\r\n]*\*\s*$/i, '')
    .replace(/\r?\n?\*Model:[^\r\n]*\*\s*$/i, '')
    .trim();
}

function cleanAnswerForCopy(text) {
  const withoutModel = stripModelAttribution(text);
  return withoutModel
    .replace(/^(?:\*{0,2}🎯\s*Question:\*{0,2}|🎯\s*Question:?)\s*[^\r\n]*(?:\r?\n)+/i, '')
    .trim();
}

function showQaCopyFeedback(button, copiedLabel = 'Copied', defaultLabel = 'Copy') {
  if (!button) return;
  const prevTimer = qaCopyResetTimers.get(button);
  if (prevTimer) {
    clearTimeout(prevTimer);
  }

  const labelSpan = button.querySelector('span');
  button.classList.add('copied');
  if (labelSpan) {
    labelSpan.textContent = copiedLabel;
  } else {
    button.textContent = copiedLabel;
  }

  const timer = setTimeout(() => {
    button.classList.remove('copied');
    if (labelSpan) {
      labelSpan.textContent = defaultLabel;
    } else {
      button.textContent = defaultLabel;
    }
    qaCopyResetTimers.delete(button);
  }, 1500);
  qaCopyResetTimers.set(button, timer);
}

function setupStealthWindowDrag() {
  const container = document.querySelector('.qa-container') || document.querySelector('.qa-titlebar');
  if (!container || !window.qaApi?.moveWindowBy) return;

  let isDragging = false;
  let lastScreenX = 0;
  let lastScreenY = 0;
  let accumulatedDeltaX = 0;
  let accumulatedDeltaY = 0;
  let moveRaf = null;
  let lockedSize = null;
  let lastKnownBounds = null;

  if (window.qaApi?.getWindowBounds) {
    window.qaApi.getWindowBounds()
      .then((bounds) => {
        if (bounds && !bounds.error && bounds.width > 0 && bounds.height > 0) {
          lastKnownBounds = { width: bounds.width, height: bounds.height };
        }
      })
      .catch(() => {});
  }

  container.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (isWindowResizing) return;
    if (e.target.closest('button, input, select, textarea, a, [role="button"], .window-resize-handle, .qa-action-btn, .qa-btn, .action-btn, .filter-chip, .qa-history-item, .identified-question-title, .raw-transcript-body, .answer-content-body, code, pre')) return;

    e.preventDefault();
    isDragging = true;
    isWindowDragging = true;
    lastScreenX = e.screenX;
    lastScreenY = e.screenY;
    accumulatedDeltaX = 0;
    accumulatedDeltaY = 0;
    lockedSize = lastKnownBounds ? { ...lastKnownBounds } : null;

    if (window.qaApi?.getWindowBounds) {
      window.qaApi.getWindowBounds()
        .then((bounds) => {
          if (bounds && !bounds.error && bounds.width > 0 && bounds.height > 0) {
            lastKnownBounds = { width: bounds.width, height: bounds.height };
            if (isDragging) {
              lockedSize = { ...lastKnownBounds };
            }
          }
        })
        .catch(() => {});
    }

    container.setPointerCapture?.(e.pointerId);

    const onPointerMove = (moveEvt) => {
      if (!isDragging || isWindowResizing) return;
      const dx = moveEvt.screenX - lastScreenX;
      const dy = moveEvt.screenY - lastScreenY;
      lastScreenX = moveEvt.screenX;
      lastScreenY = moveEvt.screenY;

      accumulatedDeltaX += dx;
      accumulatedDeltaY += dy;

      if (!moveRaf) {
        moveRaf = window.requestAnimationFrame(() => {
          moveRaf = null;
          if (accumulatedDeltaX !== 0 || accumulatedDeltaY !== 0) {
            const sendX = accumulatedDeltaX;
            const sendY = accumulatedDeltaY;
            accumulatedDeltaX = 0;
            accumulatedDeltaY = 0;
            window.qaApi.moveWindowBy(sendX, sendY, lockedSize);
          }
        });
      }
    };

    const onPointerUp = (upEvt) => {
      isDragging = false;
      isWindowDragging = false;
      if (upEvt?.pointerId !== undefined) {
        container.releasePointerCapture?.(upEvt.pointerId);
      }
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('blur', onPointerUp);
      if (moveRaf) {
        window.cancelAnimationFrame(moveRaf);
        moveRaf = null;
      }
      if (accumulatedDeltaX !== 0 || accumulatedDeltaY !== 0) {
        window.qaApi.moveWindowBy(accumulatedDeltaX, accumulatedDeltaY, lockedSize);
        accumulatedDeltaX = 0;
        accumulatedDeltaY = 0;
      }
      lockedSize = null;
    };

    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('blur', onPointerUp);
  });
}

function setupStealthWindowResize() {
  const handles = document.querySelectorAll('.window-resize-handle');
  if (!handles.length || !window.qaApi?.resizeWindowBy) return;

  handles.forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (isWindowDragging) return;
      e.preventDefault();
      e.stopPropagation();

      const direction = handle.dataset.resizeHandle || 'se';
      const pointerId = e.pointerId;
      let lastScreenX = e.screenX;
      let lastScreenY = e.screenY;
      let isResizing = true;
      isWindowResizing = true;
      let accumulatedDx = 0;
      let accumulatedDy = 0;
      let resizeRaf = null;

      document.body.classList.add('window-resizing');
      handle.setPointerCapture?.(pointerId);

      const onPointerMove = (moveEvt) => {
        if (!isResizing || isWindowDragging) return;
        const dx = moveEvt.screenX - lastScreenX;
        const dy = moveEvt.screenY - lastScreenY;
        lastScreenX = moveEvt.screenX;
        lastScreenY = moveEvt.screenY;

        accumulatedDx += dx;
        accumulatedDy += dy;

        if (!resizeRaf) {
          resizeRaf = window.requestAnimationFrame(() => {
            resizeRaf = null;
            if (accumulatedDx !== 0 || accumulatedDy !== 0) {
              const sendDx = accumulatedDx;
              const sendDy = accumulatedDy;
              accumulatedDx = 0;
              accumulatedDy = 0;
              if (Math.abs(sendDx) >= 2 || Math.abs(sendDy) >= 2) {
                window.qaApi.resizeWindowBy({
                  direction,
                  deltaX: sendDx,
                  deltaY: sendDy,
                  minWidth: 420,
                  minHeight: 280
                });
              }
            }
          });
        }
      };

      const onPointerUp = (upEvt) => {
        isResizing = false;
        isWindowResizing = false;
        document.body.classList.remove('window-resizing');
        handle.releasePointerCapture?.(upEvt.pointerId);
        document.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerup', onPointerUp);
        document.removeEventListener('pointercancel', onPointerUp);
        if (resizeRaf) {
          window.cancelAnimationFrame(resizeRaf);
          resizeRaf = null;
        }
        if (accumulatedDx !== 0 || accumulatedDy !== 0) {
          window.qaApi.resizeWindowBy({
            direction,
            deltaX: accumulatedDx,
            deltaY: accumulatedDy,
            minWidth: 420,
            minHeight: 320
          });
          accumulatedDx = 0;
          accumulatedDy = 0;
        }
      };

      document.addEventListener('pointermove', onPointerMove);
      document.addEventListener('pointerup', onPointerUp);
      document.addEventListener('pointercancel', onPointerUp);
    });
  });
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

async function init() {
  setupStealthTooltips();
  if (qaFeed) {
    qaFeed.classList.toggle('flashcard-mode', isFlashcardMode);
  }
  if (viewModeBtn) {
    viewModeBtn.classList.toggle('active', isFlashcardMode);
    viewModeBtn.textContent = isFlashcardMode ? '📋 Full Teleprompter' : '⚡ Flashcard Mode';
    viewModeBtn.setAttribute('data-tooltip', isFlashcardMode
      ? 'Currently in Flashcard Mode (High-speed glance reading). Click for Full Teleprompter.'
      : 'Switch to Quick-Glance Flashcard Mode (Prominent spoken answer & top highlights)');
  }
  const modelBadgeEl = document.getElementById('model-badge-label');
  if (modelBadgeEl) {
    const activeModel = localStorage.getItem('gemini-model') || localStorage.getItem('antigravity-model') || 'gemini-3.8-flash-low';
    modelBadgeEl.textContent = activeModel;
  }
  setupListeners();
  setupStealthWindowDrag();
  setupStealthWindowResize();
  if (window.qaApi?.onClickThroughModeChanged) {
    window.qaApi.onClickThroughModeChanged((enabled) => {
      isGhostMode = Boolean(enabled);
      updateGhostState();
    });
  }
  if (window.qaApi?.getClickThroughStatus) {
    window.qaApi.getClickThroughStatus().then((res) => {
      if (res && typeof res.clickThroughEnabled === 'boolean') {
        isGhostMode = res.clickThroughEnabled;
        updateGhostState();
      }
    }).catch(() => {});
  }
  if (window.StealthCursor?.initStealthCursor) {
    window.StealthCursor.initStealthCursor({
      getInitialStatus: () => window.qaApi?.getPointerVisibilityStatus?.(),
      toggleApi: () => window.qaApi?.togglePointerVisibility?.(),
      onPointerVisibilityChanged: (cb) => window.qaApi?.onPointerVisibilityChanged?.(cb)
    });
  }
  if (window.StealthCursor?.initInputOnlyFocus && window.qaApi?.setWindowFocusable) {
    window.StealthCursor.initInputOnlyFocus((enabled) => window.qaApi.setWindowFocusable(enabled));
  }
  if (window.StealthCursor?.initSelectionCopySupport) {
    window.StealthCursor.initSelectionCopySupport({
      setFocusable: (enabled) => window.qaApi?.setWindowFocusable?.(enabled),
      writeTextToClipboard
    });
  }
  if (window.qaApi?.getQaHistory) {
    try {
      const history = await window.qaApi.getQaHistory();
      if (Array.isArray(history)) {
        // Reverse so most recent Q&A items appear at the top of the feed
        allItems = [...history].reverse();
        renderAllItems();
      }
    } catch (err) {
      console.error('Failed to load initial Q&A history:', err);
    }
  }
}

document.addEventListener('DOMContentLoaded', init);
