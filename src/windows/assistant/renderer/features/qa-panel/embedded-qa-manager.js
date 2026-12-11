export function createEmbeddedQaManager({
    panelEl,
    listEl,
    emptyEl,
    countEl,
    clearBtn,
    detachBtn,
    closeBtn,
    windowApi,
    writeTextToClipboard,
    stripModelAttribution,
    showFeedback,
    onStateChange
}) {
    let items = [];
    let isOpen = false;
    const copyResetTimers = new WeakMap();

    function escapeHtml(text) {
        return String(text ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function extractQuestionTitle(rawQuestion, answerText) {
        if (answerText) {
            const aiQMatch = String(answerText).match(/(?:\*{0,2}🎯\s*Question:\*{0,2}|🎯\s*Question:?)\s*([^\n\r]+)/i);
            if (aiQMatch && aiQMatch[1] && aiQMatch[1].trim().length > 3) {
                return aiQMatch[1].trim();
            }
        }
        const str = String(rawQuestion || '').trim();
        if (!str) return 'Interview Question';
        if (/^screen solution analysis$/i.test(str)) {
            return 'Screen Problem Analysis (Code / OA)';
        }
        const cleaned = str
            .replace(/^\[(?:Speaker|Host|Interviewer)\s*\d*\]:?\s*/i, '')
            .replace(/^(?:Interviewer|Host|Candidate):\s*/i, '')
            .replace(/^Transcript:\s*/i, '')
            .trim();
        return cleaned.length > 130 ? `${cleaned.slice(0, 127)}...` : (cleaned || str);
    }

    function cleanAnswerForCopy(text) {
        const withoutModel = typeof stripModelAttribution === 'function'
            ? stripModelAttribution(text)
            : String(text || '').trim();
        return withoutModel
            .replace(/^(?:\*{0,2}🎯\s*Question:\*{0,2}|🎯\s*Question:?)\s*[^\r\n]*(?:\r?\n)+/i, '')
            .trim();
    }

    function formatAnswer(text, status, itemId) {
        if (window.QaAnswerFormatter?.formatAnswerContent) {
            return window.QaAnswerFormatter.formatAnswerContent(text, status, { itemId });
        }
        return escapeHtml(text || '');
    }

    function showButtonCopied(button, defaultLabel = 'Copy') {
        if (!button) return;
        const prev = copyResetTimers.get(button);
        if (prev) clearTimeout(prev);

        const span = button.querySelector('span');
        button.classList.add('copied');
        if (span) span.textContent = 'Copied';
        else button.textContent = 'Copied';

        const timer = setTimeout(() => {
            button.classList.remove('copied');
            if (span) span.textContent = defaultLabel;
            else button.textContent = defaultLabel;
            copyResetTimers.delete(button);
        }, 1500);
        copyResetTimers.set(button, timer);
    }

    function updateMeta() {
        if (countEl) {
            countEl.textContent = String(items.length);
        }
        if (emptyEl) {
            emptyEl.style.display = items.length === 0 ? 'block' : 'none';
        }
    }

    function createCardElement(item) {
        const card = document.createElement('article');
        card.className = 'embedded-qa-card';
        card.id = `embedded-qa-card-${item.id}`;
        card.dataset.id = item.id;

        const qTitle = extractQuestionTitle(item.question, item.answer);
        const statusLabel = item.status === 'evaluating' || !item.answer ? 'Live' : 'Ready';

        card.innerHTML = `
          <div class="embedded-qa-question-block">
            <div class="embedded-qa-block-header">
              <span class="embedded-qa-label">Question · <span class="embedded-qa-status ${item.status === 'evaluating' ? 'live' : ''}">${statusLabel}</span></span>
              <div class="embedded-qa-block-actions">
                <button type="button" class="mini-copy-btn copy-qa-question-btn" data-id="${item.id}" data-tooltip="Copy question" aria-label="Copy question">
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>
                  <span>Copy</span>
                </button>
                <button type="button" class="mini-delete-qa-btn" data-id="${item.id}" data-tooltip="Remove item" aria-label="Remove item">&times;</button>
              </div>
            </div>
            <div class="embedded-qa-question-text" id="embedded-qa-q-${item.id}">${escapeHtml(qTitle)}</div>
          </div>
          <div class="embedded-qa-answer-block">
            <div class="embedded-qa-block-header">
              <span class="embedded-qa-label">Answer</span>
              <button type="button" class="mini-copy-btn copy-qa-answer-btn" data-id="${item.id}" data-tooltip="Copy answer" aria-label="Copy answer">
                <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>
                <span>Copy</span>
              </button>
            </div>
            <div class="embedded-qa-answer-body" id="embedded-qa-a-${item.id}">${formatAnswer(item.answer, item.status, item.id)}</div>
          </div>
        `;
        return card;
    }

    function renderAll() {
        if (!listEl) return;
        listEl.querySelectorAll('.embedded-qa-card').forEach((node) => node.remove());
        items.forEach((item) => {
            listEl.appendChild(createCardElement(item));
        });
        updateMeta();
    }

    function setOpen(nextOpen) {
        isOpen = Boolean(nextOpen);
        if (panelEl) {
            panelEl.classList.toggle('hidden', !isOpen);
        }
        onStateChange?.(isOpen);
    }

    async function loadHistory() {
        if (!windowApi?.getQaHistory) return;
        try {
            const history = await windowApi.getQaHistory();
            if (Array.isArray(history)) {
                items = [...history].reverse();
                renderAll();
            }
        } catch (err) {
            console.error('Failed to load embedded Q&A history:', err);
        }
    }

    function init() {
        if (closeBtn) {
            closeBtn.addEventListener('click', () => setOpen(false));
        }
        if (clearBtn) {
            clearBtn.addEventListener('click', async () => {
                if (items.length === 0) return;
                items = [];
                renderAll();
                await windowApi?.clearQaHistory?.();
                showFeedback?.('Q&A history cleared', 'info');
            });
        }
        if (detachBtn) {
            detachBtn.addEventListener('click', async () => {
                setOpen(false);
                try {
                    await windowApi?.toggleQaWindow?.(true);
                } catch (err) {
                    console.error('Failed to detach Q&A window:', err);
                }
            });
        }

        if (listEl) {
            listEl.addEventListener('click', async (e) => {
                const delBtn = e.target?.closest?.('.mini-delete-qa-btn');
                if (delBtn) {
                    const id = delBtn.dataset.id;
                    items = items.filter((it) => String(it.id) !== String(id));
                    renderAll();
                    await windowApi?.deleteQaItem?.(id);
                    return;
                }

                const copyQBtn = e.target?.closest?.('.copy-qa-question-btn');
                if (copyQBtn) {
                    const id = copyQBtn.dataset.id;
                    const item = items.find((it) => String(it.id) === String(id));
                    const qText = String(
                        (item ? extractQuestionTitle(item.question, item.answer) : '') ||
                        document.getElementById(`embedded-qa-q-${id}`)?.innerText ||
                        ''
                    ).trim();
                    if (qText) {
                        await writeTextToClipboard?.(qText);
                        showButtonCopied(copyQBtn, 'Copy');
                    }
                    return;
                }

                const copyABtn = e.target?.closest?.('.copy-qa-answer-btn');
                if (copyABtn) {
                    const id = copyABtn.dataset.id;
                    const item = items.find((it) => String(it.id) === String(id));
                    const raw = String(item?.answer || document.getElementById(`embedded-qa-a-${id}`)?.innerText || '').trim();
                    const cleaned = cleanAnswerForCopy(raw);
                    if (cleaned) {
                        await writeTextToClipboard?.(cleaned);
                        showButtonCopied(copyABtn, 'Copy');
                    }
                    return;
                }

                const copyCodeBtn = e.target?.closest?.('.copy-code-btn');
                if (copyCodeBtn) {
                    const code = decodeURIComponent(copyCodeBtn.dataset.code || '');
                    if (code) {
                        await writeTextToClipboard?.(code);
                        showButtonCopied(copyCodeBtn, 'Copy');
                    }
                }
            });
        }

        if (windowApi?.onQaItemAdded) {
            windowApi.onQaItemAdded((item) => {
                const idx = items.findIndex((it) => String(it.id) === String(item.id));
                if (idx >= 0) {
                    items[idx] = { ...items[idx], ...item };
                    const oldCard = document.getElementById(`embedded-qa-card-${item.id}`);
                    if (oldCard && listEl) {
                        listEl.replaceChild(createCardElement(items[idx]), oldCard);
                    }
                } else {
                    items.unshift(item);
                    if (listEl) {
                        listEl.prepend(createCardElement(item));
                    }
                }
                updateMeta();
            });
        }

        if (windowApi?.onQaAnswerChunk) {
            windowApi.onQaAnswerChunk((data) => {
                let item = items.find((it) => String(it.id) === String(data.id));
                if (!item) {
                    item = {
                        id: data.id,
                        question: 'Interview Question',
                        answer: '',
                        status: 'evaluating'
                    };
                    items.unshift(item);
                    if (listEl) listEl.prepend(createCardElement(item));
                    updateMeta();
                }
                item.answer = (item.answer || '') + (data.chunk || '');
                item.status = 'evaluating';
                const ansEl = document.getElementById(`embedded-qa-a-${item.id}`);
                if (ansEl) ansEl.innerHTML = formatAnswer(item.answer, 'evaluating', item.id);
                const qEl = document.getElementById(`embedded-qa-q-${item.id}`);
                if (qEl) qEl.textContent = extractQuestionTitle(item.question, item.answer);
            });
        }

        if (windowApi?.onQaAnswerComplete) {
            windowApi.onQaAnswerComplete((data) => {
                let item = items.find((it) => String(it.id) === String(data.id));
                if (!item) {
                    item = {
                        id: data.id,
                        question: data.identifiedQuestion || 'Interview Question',
                        answer: data.answer || '',
                        status: 'completed'
                    };
                    items.unshift(item);
                    if (listEl) listEl.prepend(createCardElement(item));
                } else {
                    item.answer = data.answer || item.answer;
                    item.status = 'completed';
                }
                const ansEl = document.getElementById(`embedded-qa-a-${item.id}`);
                if (ansEl) ansEl.innerHTML = formatAnswer(item.answer, 'completed', item.id);
                const qEl = document.getElementById(`embedded-qa-q-${item.id}`);
                if (qEl) qEl.textContent = extractQuestionTitle(item.question, item.answer);
                updateMeta();
            });
        }

        if (windowApi?.onQaHistoryCleared) {
            windowApi.onQaHistoryCleared(() => {
                items = [];
                renderAll();
            });
        }

        loadHistory();
    }

    return {
        init,
        setOpen,
        isOpen: () => isOpen,
        toggle: () => setOpen(!isOpen)
    };
}
