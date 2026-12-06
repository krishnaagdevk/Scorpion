'use strict';

(function (root) {
  const TRANSLATE_LANGUAGES = [
    { id: 'python', label: 'Python', aliases: ['py', 'python', 'python3'] },
    { id: 'java', label: 'Java', aliases: ['java'] },
    { id: 'cpp', label: 'C++', aliases: ['cpp', 'c++', 'cc', 'cxx'] },
    { id: 'typescript', label: 'TypeScript', aliases: ['ts', 'typescript'] },
    { id: 'go', label: 'Go', aliases: ['go', 'golang'] }
  ];

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function autoRepairIncompleteMarkdown(text) {
    if (!text) return '';
    let sanitized = String(text);

    const codeFences = (sanitized.match(/```/g) || []).length;
    if (codeFences % 2 !== 0) {
      sanitized += '\n```';
    }

    const boldMarkers = (sanitized.match(/\*\*/g) || []).length;
    if (boldMarkers % 2 !== 0) {
      sanitized += '**';
    }

    return sanitized;
  }

  function formatInlineMarkdown(text) {
    return escapeHtml(text)
      .replace(/\*\*(.*?)\*\*/g, '<strong class="keyword-highlight">$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
  }

  function normalizeCodeLanguage(rawLang = '') {
    const lower = String(rawLang || '').trim().toLowerCase();
    for (const entry of TRANSLATE_LANGUAGES) {
      if (entry.aliases.includes(lower)) {
        return entry.id;
      }
    }
    return lower || 'code';
  }

  function parseBulletItems(rawBlock = '') {
    const lines = String(rawBlock || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    const items = [];
    for (const line of lines) {
      const cleaned = line
        .replace(/^(?:[-*•]|\d+\.)\s*/, '')
        .replace(/^\[|\]$/g, '')
        .trim();
      if (cleaned) {
        items.push(cleaned);
      }
    }
    return items.slice(0, 4);
  }

  /**
   * Extracts Clarifying Questions and Likely Follow-Ups sections into chip arrays
   * and returns the remaining markdown text.
   */
  function extractQuestionChips(text = '') {
    const clarifying = [];
    const followUps = [];

    const sectionPattern = /(?:\*{0,2}(Clarifying\s+questions|Ask\s+before\s+solving|Likely\s+follow-ups|Follow-up\s+questions|Optional\s+follow-ups):\*{0,2}:?\s*)(?:\r?\n)?([^\n\r]+(?:\r?\n\s*(?:[-*•]|\d+\.)\s+[^\n\r]+)*|(?:(?:\r?\n)?\s*(?:[-*•]|\d+\.)\s+[^\n\r]+)+)/gi;

    const remaining = String(text || '').replace(sectionPattern, (_match, heading, body) => {
      const parsed = parseBulletItems(body);
      if (/clarifying|before\s+solving/i.test(heading)) {
        clarifying.push(...parsed);
      } else {
        followUps.push(...parsed);
      }
      return '';
    });

    return {
      clarifying: clarifying.slice(0, 3),
      followUps: followUps.slice(0, 3),
      remaining
    };
  }

  function extractFirstPitfall(calloutText = '') {
    const lines = parseBulletItems(calloutText);
    if (lines.length === 0) return '';
    const first = lines[0].replace(/\*\*/g, '').replace(/`/g, '').trim();
    return first.length > 72 ? `${first.slice(0, 69)}...` : first;
  }

  /**
   * Extracts Time, Space, and primary Key Pitfall for the pinned 1-line strip
   * displayed directly above each code block.
   */
  function extractPinnedCodeSummary(complexityText = '', calloutText = '') {
    const comp = String(complexityText || '').trim();
    const timeMatch = comp.match(/Time\s*[:=]?\s*([O0]\([^)]+\)|[^\s|;,]+)/i);
    const spaceMatch = comp.match(/Space\s*[:=]?\s*([O0]\([^)]+\)|[^\s|;,]+)/i);
    const pitfall = extractFirstPitfall(calloutText);

    return {
      time: timeMatch ? timeMatch[1].trim() : '',
      space: spaceMatch ? spaceMatch[1].trim() : '',
      pitfall
    };
  }

  function renderPinnedSummaryBar(summary) {
    if (!summary || (!summary.time && !summary.space && !summary.pitfall)) {
      return '';
    }
    const parts = [];
    if (summary.time) {
      parts.push(`<span class="pinned-summary-item time"><span class="pinned-icon">⏱️</span><strong>Time:</strong> ${escapeHtml(summary.time)}</span>`);
    }
    if (summary.space) {
      parts.push(`<span class="pinned-summary-item space"><span class="pinned-icon">💾</span><strong>Space:</strong> ${escapeHtml(summary.space)}</span>`);
    }
    if (summary.pitfall) {
      parts.push(`<span class="pinned-summary-item pitfall" title="${escapeHtml(summary.pitfall)}"><span class="pinned-icon">⚠️</span><strong>Pitfall:</strong> ${escapeHtml(summary.pitfall)}</span>`);
    }
    return `<div class="pinned-code-summary-bar">${parts.join('<span class="pinned-sep">·</span>')}</div>`;
  }

  function renderChipsGroup({ title, icon, chips, chipClass, emptyTooltip }) {
    if (!Array.isArray(chips) || chips.length === 0) {
      return '';
    }
    const chipsHtml = chips.map((q) => {
      const encoded = encodeURIComponent(q);
      return `<button type="button" class="question-chip ${chipClass}" data-question="${encoded}" data-tooltip="${escapeHtml(emptyTooltip)}">${escapeHtml(q)}</button>`;
    }).join('');
    return `
      <div class="teleprompter-chips-group">
        <div class="chips-group-header">
          <span class="chips-icon">${icon}</span>
          <span class="chips-title">${escapeHtml(title)}</span>
        </div>
        <div class="chips-list">${chipsHtml}</div>
      </div>
    `;
  }

  function extractTranslatedCodeBlock(rawResponse = '', fallbackLang = 'code') {
    const text = String(rawResponse || '').trim();
    const fenceMatch = text.match(/```([a-zA-Z0-9_\-+]*)\r?\n([\s\S]*?)```/);
    if (fenceMatch) {
      return {
        lang: (fenceMatch[1] || fallbackLang).trim() || fallbackLang,
        code: fenceMatch[2].trim()
      };
    }
    return {
      lang: fallbackLang,
      code: text
    };
  }

  function formatAnswerContent(text, status = 'completed', options = {}) {
    if (!text) {
      return `
        <div class="teleprompter-loading-state">
          <div class="teleprompter-pulse-bar">
            <span class="pulse-spark">⚡</span>
            <span>Identifying interview question & crafting targeted solution...</span>
          </div>
        </div>
      `;
    }

    const itemId = options.itemId ? String(options.itemId) : '';
    const workingText = status === 'evaluating' ? autoRepairIncompleteMarkdown(text) : String(text);

    // 1. Extract Code Blocks into tokens first so inner contents are protected
    const codeBlocks = [];
    let processed = workingText.replace(/```([a-zA-Z0-9_\-+]*)\n?([\s\S]*?)```/g, (_match, lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push({ lang: lang || 'code', code: code.trim() });
      return `\n__CODE_BLOCK_${idx}__\n`;
    });

    // 2. Strip out duplicate **🎯 Question:** from the body since it's displayed in the top header
    processed = processed.replace(/(?:\*{0,2}🎯\s*Question:\*{0,2}|🎯\s*Question:?)\s*[^\n\r]+(?:\r?\n)*/gi, '');

    // 3. Extract Clarifying Questions & Likely Follow-Ups chips
    const chipExtraction = extractQuestionChips(processed);
    processed = chipExtraction.remaining;

    // 4. Extract "Say this (Opening / Headline / Direct / Spoken story)" or "/btw" into a standout teleprompter card
    let sayThisCard = '';
    const sayThisMatch = processed.match(
      /(?:\*{0,2}[🎙️💬]?\s*(?:Say\s+this(?:\s*\([^)]+\))?|\/btw|Direct\s+Answer|Quick\s+Answer):?\*{0,2}:?\s*)(?:<br>|\n)*([“"'][^<>\n\r]+[”"']|[^\n\r]+(?=\r?\n\r?\n|\*{0,2}[A-Z]|$))/i
    );
    if (sayThisMatch) {
      const rawSayText = sayThisMatch[1].replace(/^[“"']+|[”"']+$/g, '').trim();
      sayThisCard = `
        <div class="teleprompter-say-card">
          <div class="say-header">
            <span class="say-icon">🎙️</span>
            <span class="say-label">SAY THIS OUT LOUD (Instant Spoken Answer)</span>
            <span class="say-badge">First 5 Seconds</span>
          </div>
          <div class="say-quote">"${escapeHtml(rawSayText)}"</div>
        </div>
      `;
      processed = processed.replace(sayThisMatch[0], '');
    }

    // 5. Extract "Complexity:"
    let complexityRaw = '';
    let complexityPills = '';
    const complexityMatch = processed.match(
      /(?:\*{0,2}Complexity:\*{0,2}:?\s*)([^\n\r]+)/i
    );
    if (complexityMatch) {
      complexityRaw = complexityMatch[1].trim();
      const timeMatch = complexityRaw.match(/Time\s*[:=]?\s*([O0]\([^)]+\)|[^\s|;,]+)/i);
      const spaceMatch = complexityRaw.match(/Space\s*[:=]?\s*([O0]\([^)]+\)|[^\s|;,]+)/i);

      let pillsHtml = '';
      if (timeMatch) {
        pillsHtml += `<span class="metric-pill time"><span class="metric-icon">⏱️</span><strong>Time:</strong> ${escapeHtml(timeMatch[1])}</span>`;
      }
      if (spaceMatch) {
        pillsHtml += `<span class="metric-pill space"><span class="metric-icon">💾</span><strong>Space:</strong> ${escapeHtml(spaceMatch[1])}</span>`;
      }
      if (!pillsHtml) {
        pillsHtml = `<span class="metric-pill generic"><span class="metric-icon">⚡</span>${escapeHtml(complexityRaw)}</span>`;
      }

      complexityPills = `
        <div class="teleprompter-metrics-bar">
          ${pillsHtml}
        </div>
      `;
      processed = processed.replace(complexityMatch[0], '');
    }

    // 6. Extract "Edge cases to mention:" or "Key Trade-offs:"
    let callouts = '';
    let firstCalloutBody = '';
    processed = processed.replace(
      /(?:\*{0,2}(Edge cases to mention|Key Trade-offs|Important Note|Gotchas):\*{0,2}:?\s*)([^\n\r]+(?:\r?\n(?:[-*•]|\s{2,})[^\n\r]+)*)/gi,
      (_m, label, content) => {
        const trimmedContent = content.trim();
        if (!firstCalloutBody) {
          firstCalloutBody = trimmedContent;
        }
        callouts += `
          <div class="teleprompter-callout-card">
            <div class="callout-header">
              <span class="callout-icon">💡</span>
              <span class="callout-title">${escapeHtml(label)}</span>
            </div>
            <div class="callout-body">${escapeHtml(trimmedContent)}</div>
          </div>
        `;
        return '';
      }
    );

    const pinnedSummary = extractPinnedCodeSummary(complexityRaw, firstCalloutBody);
    const pinnedSummaryHtml = renderPinnedSummaryBar(pinnedSummary);

    // 7. Section headers
    processed = processed.replace(
      /(?:\*{0,2}(Approach|Architecture & Components|Data Flow|Talking points|Deep dive|Key Points|Solution Framework):\*{0,2}:?)/gi,
      (_m, title) => {
        return `\n<div class="teleprompter-section-header"><span class="section-icon">📋</span><span class="section-title">${escapeHtml(title)}</span></div>\n`;
      }
    );

    // 8. Parse lists (bullet points)
    const lines = processed.split(/\r?\n/);
    const formattedLines = [];
    let inList = false;

    for (const line of lines) {
      const bulletMatch = line.match(/^(\s*)(?:[-*•]|\d+\.)\s+(.+)$/);
      if (bulletMatch) {
        if (!inList) {
          formattedLines.push('<ul class="teleprompter-bullets">');
          inList = true;
        }
        formattedLines.push(`<li class="teleprompter-bullet-item"><span class="bullet-glow"></span><span class="bullet-text">${formatInlineMarkdown(bulletMatch[2])}</span></li>`);
      } else {
        if (inList) {
          formattedLines.push('</ul>');
          inList = false;
        }
        if (line.trim().length > 0) {
          if (line.includes('__CODE_BLOCK_') || line.includes('class="teleprompter-section-header"')) {
            formattedLines.push(line);
          } else {
            formattedLines.push(`<p class="teleprompter-para">${formatInlineMarkdown(line)}</p>`);
          }
        }
      }
    }
    if (inList) {
      formattedLines.push('</ul>');
    }

    let finalBody = formattedLines.join('\n');

    // 9. Re-inject Code Blocks with Pinned Complexity/Edge-Case Header + One-Click Language Re-Translate pills
    finalBody = finalBody.replace(/__CODE_BLOCK_(\d+)__/g, (_match, idx) => {
      const blockIndex = Number(idx);
      const block = codeBlocks[blockIndex];
      if (!block) return '';
      const activeLangId = normalizeCodeLanguage(block.lang);
      const langPillsHtml = TRANSLATE_LANGUAGES.map((entry) => {
        const isActive = entry.id === activeLangId;
        return `<button type="button" class="translate-lang-pill${isActive ? ' active' : ''}" data-target-lang="${escapeHtml(entry.label)}" data-lang-id="${escapeHtml(entry.id)}" data-item-id="${escapeHtml(itemId)}" data-block-index="${blockIndex}" data-tooltip="Re-translate snippet to ${escapeHtml(entry.label)}">${escapeHtml(entry.label)}</button>`;
      }).join('');

      return `
        <div class="qa-code-section" data-item-id="${escapeHtml(itemId)}" data-block-index="${blockIndex}">
          ${pinnedSummaryHtml}
          <div class="qa-code-block" data-original-lang="${escapeHtml(block.lang || 'code')}" data-original-code="${encodeURIComponent(block.code)}">
            <div class="code-header">
              <div class="code-header-left">
                <span class="code-lang-pill">${escapeHtml((block.lang || 'CODE').toUpperCase())}</span>
                <div class="code-translate-pills">${langPillsHtml}</div>
              </div>
              <button class="action-pill-btn copy-code-btn" data-code="${encodeURIComponent(block.code)}">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>
                Copy Code
              </button>
            </div>
            <pre class="code-content"><code>${escapeHtml(block.code)}</code></pre>
          </div>
        </div>
      `;
    });

    const clarifyingChipsHtml = renderChipsGroup({
      title: 'Ask Before Solving (Clarifying Questions)',
      icon: '❓',
      chips: chipExtraction.clarifying,
      chipClass: 'clarifying',
      emptyTooltip: 'Click to copy clarifying question'
    });

    const followUpChipsHtml = renderChipsGroup({
      title: 'Likely Follow-Ups',
      icon: '🔀',
      chips: chipExtraction.followUps,
      chipClass: 'followup',
      emptyTooltip: 'Click to generate an instant answer for this follow-up'
    });

    const streamingCursor = status === 'evaluating'
      ? '<span class="teleprompter-streaming-cursor">▌</span>'
      : '';

    // Avoid duplicating complexity pills if we already rendered the pinned strip above a code block
    const trailingMetrics = codeBlocks.length > 0 && pinnedSummaryHtml ? '' : complexityPills;

    return `
      ${sayThisCard}
      ${clarifyingChipsHtml ? `<div class="teleprompter-chips-section">${clarifyingChipsHtml}</div>` : ''}
      ${finalBody}
      ${trailingMetrics}
      ${callouts}
      ${followUpChipsHtml ? `<div class="teleprompter-chips-section">${followUpChipsHtml}</div>` : ''}
      ${streamingCursor}
    `.trim();
  }

  const api = {
    TRANSLATE_LANGUAGES,
    escapeHtml,
    autoRepairIncompleteMarkdown,
    formatInlineMarkdown,
    normalizeCodeLanguage,
    extractQuestionChips,
    extractPinnedCodeSummary,
    extractTranslatedCodeBlock,
    formatAnswerContent
  };

  if (typeof root !== 'undefined') {
    root.QaAnswerFormatter = api;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
