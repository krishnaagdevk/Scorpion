export function createChatUiManager({
    chatContainer,
    chatMessagesElement,
    chatComposer,
    chatManualInput,
    chatManualSend,
    messageStore,
    maxChatInputHeight,
    escapeHtml: escapeHtmlProp,
    updateUi,
    onMessagesChanged,
    showFeedback,
    addMonitorLog,
    isAutoScrollEnabled = () => true,
    onMessageSubmitted
}) {
    const safeEscapeHtml = typeof escapeHtmlProp === 'function'
        ? escapeHtmlProp
        : (val) => String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');

    function autoRepairIncompleteMarkdown(text) {
        if (!text) return '';
        let sanitized = String(text);

        // Check for unclosed code fence (odd count of ```)
        const codeFences = (sanitized.match(/```/g) || []).length;
        if (codeFences % 2 !== 0) {
            sanitized += '\n```';
        }

        // Check for unclosed bold markers (odd count of **)
        const boldMarkers = (sanitized.match(/\*\*/g) || []).length;
        if (boldMarkers % 2 !== 0) {
            sanitized += '**';
        }

        return sanitized;
    }

    function formatProseSegment(escapedSegment) {
        let formatted = escapedSegment
            .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
            .replace(/\*(.*?)\*/g, '<em>$1</em>')
            .replace(/`([^`]+)`/g, '<code>$1</code>');

        formatted = formatted.replace(
            /(?:<strong>)?(?:[💬🎙️]\s*)?Say this(?:\s*\([^)]+\))?:?(?:<\/strong>)?:?\s*(?:<br>|\n)*([“"&#39;][^<\n]+[”"&#39;]|[^\n<]+(?=\n\n|<br><br>|<strong>|$))/i,
            '<div class="teleprompter-say-this"><div class="teleprompter-say-header"><span class="say-icon">🎙️</span><span>Say this (Opening)</span></div><div class="teleprompter-say-body">$1</div></div>'
        );

        formatted = formatted.replace(
            /(?:<strong>)?🎯\s*Question:?(?:<\/strong>)?:?\s*([^<\n]+)/i,
            '<div class="teleprompter-question"><span class="teleprompter-badge">🎯 Question</span><span class="teleprompter-qtext">$1</span></div>'
        );

        formatted = formatted.replace(
            /(?:<strong>)?💬\s*\/btw\s*(?:Quick Answer)?:?(?:<\/strong>)?:?/i,
            '<div class="teleprompter-say-header"><span class="say-icon">💬</span><span class="btw-badge">/btw Quick Answer</span></div>'
        );

        return formatted;
    }

    function formatResponse(text, isStreaming = false) {
        if (!text) return '';
        const workingText = isStreaming ? autoRepairIncompleteMarkdown(text) : String(text);

        const codeBlocks = [];
        const withPlaceholders = workingText.replace(/```([a-zA-Z0-9_\-+]*)?\n?([\s\S]*?)```/g, (_m, lang, code) => {
            const idx = codeBlocks.length;
            const displayLang = safeEscapeHtml(lang || 'code');
            const escapedCode = safeEscapeHtml(code);
            codeBlocks.push(
                `<div class="code-block-wrapper"><div class="code-block-header"><span class="code-lang">${displayLang}</span><button class="copy-code-btn" type="button">Copy Code</button></div><pre><code class="language-${displayLang}">${escapedCode}</code></pre></div>`
            );
            return `\x00CODE_BLOCK_${idx}\x00`;
        });

        let formatted = formatProseSegment(safeEscapeHtml(withPlaceholders));
        formatted = formatted.replace(/\n/g, '<br>');
        formatted = formatted.replace(/\x00CODE_BLOCK_(\d+)\x00/g, (_m, idx) => codeBlocks[Number(idx)] || '');

        if (isStreaming) {
            formatted += '<span class="streaming-cursor" aria-hidden="true"></span>';
        }

        return formatted;
    }

    function isChatNearBottom(threshold = 28) {
        if (!chatMessagesElement) {
            return true;
        }

        const distanceFromBottom =
            chatMessagesElement.scrollHeight - chatMessagesElement.clientHeight - chatMessagesElement.scrollTop;
        return distanceFromBottom <= threshold;
    }

    function addChatMessage(type, content, options = {}) {
        if (!chatMessagesElement) {
            return null;
        }

        const shouldAutoScroll = isChatNearBottom();

        const timestampDate = new Date();
        const record = messageStore.add(type, content, {
            id: options.id,
            timestamp: timestampDate,
            canToggleAi: options.canToggleAi,
            includeInAi: options.includeInAi,
            screenshotId: options.screenshotId
        });

        const messageDiv = document.createElement('div');
        messageDiv.className = `chat-message ${type}-message`;
        messageDiv.dataset.messageId = record.id;
        if (record.canToggleAi) {
            messageDiv.classList.add('ai-toggleable');
            messageDiv.classList.add(record.includeInAi ? 'ai-included' : 'ai-excluded');
        }

        const timestamp = timestampDate.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit'
        });

        let icon = '\u2139\uFE0F';
        let label = '';
        let contentClass = 'message-content';
        let safeContent = safeEscapeHtml(content);

        switch (type) {
            case 'voice':
            case 'voice-mic':
                icon = '\u{1F3A4}';
                label = 'You';
                break;

            case 'voice-system':
                icon = '\u{1F50A}';
                label = 'Host';
                break;

            case 'screenshot':
                icon = '\u{1F4F8}';
                break;

            case 'ai-response':
                icon = '\u{1F916}';
                contentClass = 'message-content ai-response';
                safeContent = formatResponse(content);
                break;

            case 'system':
                icon = '\u2139\uFE0F';
                contentClass = 'message-content system-message';
                break;
        }

        const labelHtml = label ? `<span class="message-label">${label}</span>` : '';
        const toggleHtml = record.canToggleAi
            ? `<button class="ai-include-toggle ${record.includeInAi ? 'included' : 'excluded'}" data-message-id="${record.id}" type="button" aria-label="Toggle AI context" aria-pressed="${record.includeInAi ? 'true' : 'false'}">${record.includeInAi ? '-' : '+'}</button>`
            : '';
        const copyHtml = `<button class="message-copy-btn" data-message-id="${record.id}" type="button" aria-label="Copy message"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg><span class="copy-btn-label">Copy</span></button>`;
        const messageActionsHtml = `<span class="message-actions">${toggleHtml}${copyHtml}</span>`;
        const exclusionHtml = record.canToggleAi
            ? '<div class="ai-excluded-note">Excluded from AI context</div>'
            : '';

        const messageContent = `
        <div class="message-header">
            <span class="message-icon">${icon}</span>
            ${labelHtml}
            ${messageActionsHtml}
            <span class="message-time">${timestamp}</span>
        </div>
        <div class="${contentClass}">${exclusionHtml}${safeContent}</div>
    `;

        messageDiv.innerHTML = messageContent;
        chatMessagesElement.appendChild(messageDiv);

        if (shouldAutoScroll && isAutoScrollEnabled()) {
            chatMessagesElement.scrollTop = chatMessagesElement.scrollHeight;
        }

        onMessagesChanged?.(messageStore.getMessages());
        updateUi?.();

        return record;
    }

    function updateChatComposerHeight() {
        if (!chatContainer || !chatComposer) {
            return;
        }

        // Remove the variable first so the min-height constraint is cleared,
        // allowing getBoundingClientRect to return the natural content height
        // instead of being held at the previous (potentially stale) large value.
        chatContainer.style.removeProperty('--chat-composer-height');
        const composerHeight = Math.max(0, Math.round(chatComposer.getBoundingClientRect().height));
        if (composerHeight > 0) {
            chatContainer.style.setProperty('--chat-composer-height', `${composerHeight}px`);
        }
    }

    function autoResizeManualInput() {
        if (!chatManualInput) {
            return;
        }

        chatManualInput.style.height = 'auto';
        const nextHeight = Math.min(chatManualInput.scrollHeight, maxChatInputHeight);
        chatManualInput.style.height = `${Math.max(24, nextHeight)}px`;
        chatManualInput.style.overflowY = chatManualInput.scrollHeight > maxChatInputHeight ? 'auto' : 'hidden';
        updateChatComposerHeight();
    }

    function updateManualComposerState() {
        if (!chatManualInput || !chatManualSend) {
            return;
        }

        chatManualSend.disabled = String(chatManualInput.value || '').trim().length === 0;
    }

    function updateChatMessageContent(messageId, newContent, options = {}) {
        const isStreaming = Boolean(options?.isStreaming);
        const record = messageStore.findById(messageId);
        if (record) {
            record.content = newContent;
        }

        if (!chatMessagesElement) return;

        const messageEl = chatMessagesElement.querySelector(`[data-message-id="${messageId}"]`);
        if (!messageEl) return;

        const contentEl = messageEl.querySelector('.message-content');
        if (!contentEl) return;

        const shouldAutoScroll = isChatNearBottom();
        contentEl.innerHTML = formatResponse(newContent, isStreaming);

        if (shouldAutoScroll && isAutoScrollEnabled()) {
            chatMessagesElement.scrollTop = chatMessagesElement.scrollHeight;
        }
    }

    function createCodeBlockElement(lang) {
        const displayLang = String(lang || 'code').trim() || 'code';
        const wrapper = document.createElement('div');
        wrapper.className = 'code-block-wrapper';

        const header = document.createElement('div');
        header.className = 'code-block-header';

        const langSpan = document.createElement('span');
        langSpan.className = 'code-lang';
        langSpan.textContent = displayLang;

        const copyBtn = document.createElement('button');
        copyBtn.className = 'copy-code-btn';
        copyBtn.type = 'button';
        copyBtn.textContent = 'Copy Code';

        header.appendChild(langSpan);
        header.appendChild(copyBtn);

        const pre = document.createElement('pre');
        const codeEl = document.createElement('code');
        codeEl.className = `language-${displayLang}`;
        pre.appendChild(codeEl);

        wrapper.appendChild(header);
        wrapper.appendChild(pre);
        return { wrapper, codeEl };
    }

    function createStreamingSession(messageId) {
        let targetText = '';
        let displayedText = '';
        let renderedRawText = '';
        let lineBuffer = '';
        let inCodeFence = false;
        let activeCodeEl = null;
        let activeLineEl = null;
        let cursorEl = null;
        let initializedDom = false;
        let animFrameId = null;
        let isFinalized = false;

        function getContentEl() {
            if (!chatMessagesElement) return null;
            const messageEl = chatMessagesElement.querySelector(`[data-message-id="${messageId}"]`);
            return messageEl ? messageEl.querySelector('.message-content') : null;
        }

        function canUseIncrementalDom(contentEl) {
            return Boolean(
                contentEl &&
                typeof document !== 'undefined' &&
                typeof document.createElement === 'function' &&
                typeof contentEl.insertBefore === 'function' &&
                typeof contentEl.appendChild === 'function'
            );
        }

        function ensureCursor(contentEl) {
            if (!cursorEl) {
                cursorEl = document.createElement('span');
                cursorEl.className = 'streaming-cursor';
                cursorEl.setAttribute('aria-hidden', 'true');
            }
            if (cursorEl.parentNode !== contentEl) {
                contentEl.appendChild(cursorEl);
            }
            return cursorEl;
        }

        function insertBeforeCursor(contentEl, node) {
            const cursor = ensureCursor(contentEl);
            contentEl.insertBefore(node, cursor);
        }

        function clearActiveLineEl() {
            if (activeLineEl && activeLineEl.parentNode) {
                activeLineEl.parentNode.removeChild(activeLineEl);
            }
            activeLineEl = null;
        }

        function renderLineElement(lineText) {
            const span = document.createElement('span');
            span.className = 'stream-line';
            span.innerHTML = formatProseSegment(safeEscapeHtml(lineText));
            return span;
        }

        function appendDeltaToDom(delta, flushAll = false) {
            const contentEl = getContentEl();
            if (!canUseIncrementalDom(contentEl)) {
                updateChatMessageContent(messageId, displayedText, { isStreaming: !flushAll });
                return;
            }

            const shouldAutoScroll = isChatNearBottom();
            if (!initializedDom) {
                contentEl.innerHTML = '';
                initializedDom = true;
            }

            const record = messageStore.findById(messageId);
            if (record) {
                record.content = displayedText;
            }

            lineBuffer += delta;

            while (true) {
                const nlIdx = lineBuffer.indexOf('\n');
                if (nlIdx === -1) {
                    break;
                }

                const line = lineBuffer.slice(0, nlIdx);
                lineBuffer = lineBuffer.slice(nlIdx + 1);

                if (inCodeFence) {
                    if (/^\s*```\s*$/.test(line)) {
                        inCodeFence = false;
                        activeCodeEl = null;
                    } else if (activeCodeEl) {
                        activeCodeEl.appendChild(document.createTextNode(`${line}\n`));
                    }
                    continue;
                }

                const openFenceMatch = line.match(/^\s*```([a-zA-Z0-9_\-+]*)\s*$/);
                if (openFenceMatch) {
                    clearActiveLineEl();
                    const { wrapper, codeEl } = createCodeBlockElement(openFenceMatch[1]);
                    insertBeforeCursor(contentEl, wrapper);
                    inCodeFence = true;
                    activeCodeEl = codeEl;
                    continue;
                }

                clearActiveLineEl();
                if (line.length > 0) {
                    insertBeforeCursor(contentEl, renderLineElement(line));
                }
                insertBeforeCursor(contentEl, document.createElement('br'));
            }

            if (flushAll) {
                if (lineBuffer.length > 0) {
                    if (inCodeFence) {
                        if (!/^\s*```\s*$/.test(lineBuffer) && activeCodeEl) {
                            activeCodeEl.appendChild(document.createTextNode(lineBuffer));
                        }
                        inCodeFence = false;
                        activeCodeEl = null;
                    } else {
                        clearActiveLineEl();
                        insertBeforeCursor(contentEl, renderLineElement(lineBuffer));
                    }
                    lineBuffer = '';
                } else {
                    clearActiveLineEl();
                }

                if (cursorEl && cursorEl.parentNode) {
                    cursorEl.parentNode.removeChild(cursorEl);
                }
                cursorEl = null;
            } else if (!inCodeFence) {
                if (lineBuffer.length > 0 && !/^\s*`{1,3}/.test(lineBuffer)) {
                    if (!activeLineEl) {
                        activeLineEl = document.createElement('span');
                        activeLineEl.className = 'stream-line stream-line-partial';
                        insertBeforeCursor(contentEl, activeLineEl);
                    }
                    activeLineEl.innerHTML = formatProseSegment(safeEscapeHtml(lineBuffer));
                } else {
                    clearActiveLineEl();
                }
                ensureCursor(contentEl);
            } else {
                // Inside an open code fence: stream non-backtick partial lines directly to <code> text node
                if (lineBuffer.length > 0 && !lineBuffer.trimStart().startsWith('`') && activeCodeEl) {
                    activeCodeEl.appendChild(document.createTextNode(lineBuffer));
                    lineBuffer = '';
                }
                ensureCursor(contentEl);
            }

            renderedRawText = displayedText;

            if (shouldAutoScroll && isAutoScrollEnabled()) {
                chatMessagesElement.scrollTop = chatMessagesElement.scrollHeight;
            }
        }

        function tick() {
            if (displayedText.length < targetText.length) {
                const remaining = targetText.length - displayedText.length;
                const step = remaining > 150 ? remaining : (remaining > 50 ? 30 : (remaining > 15 ? 15 : remaining));
                const nextLength = Math.min(targetText.length, displayedText.length + step);
                const delta = targetText.slice(displayedText.length, nextLength);
                displayedText = targetText.slice(0, nextLength);

                const flushNow = isFinalized && displayedText.length === targetText.length;
                appendDeltaToDom(delta, flushNow);

                if (!flushNow) {
                    animFrameId = requestAnimationFrame(tick);
                } else {
                    animFrameId = null;
                }
            } else if (isFinalized) {
                appendDeltaToDom('', true);
                animFrameId = null;
            } else {
                animFrameId = null;
            }
        }

        function appendChunk(deltaText) {
            if (!deltaText) return;
            targetText += deltaText;
            if (!animFrameId) {
                animFrameId = requestAnimationFrame(tick);
            }
        }

        function complete(finalText) {
            isFinalized = true;
            if (typeof finalText === 'string' && finalText.length > 0) {
                if (renderedRawText && !finalText.startsWith(renderedRawText)) {
                    // Divergent final text (e.g. non-streamed fallback): reset incremental state cleanly
                    displayedText = '';
                    renderedRawText = '';
                    lineBuffer = '';
                    inCodeFence = false;
                    activeCodeEl = null;
                    activeLineEl = null;
                    initializedDom = false;
                }
                targetText = finalText;
            }
            if (!animFrameId) {
                animFrameId = requestAnimationFrame(tick);
            }
        }

        function abort() {
            if (isFinalized) return;
            if (animFrameId) {
                cancelAnimationFrame(animFrameId);
                animFrameId = null;
            }
        }

        // Failover restarted the stream: drop partial text, keep any heading prefix.
        function reset(prefix = '') {
            targetText = prefix;
            displayedText = '';
            renderedRawText = '';
            lineBuffer = '';
            inCodeFence = false;
            activeCodeEl = null;
            activeLineEl = null;
            cursorEl = null;
            initializedDom = false;
            if (prefix) {
                displayedText = prefix;
                appendDeltaToDom(prefix, false);
            } else {
                updateChatMessageContent(messageId, '...', { isStreaming: true });
            }
        }

        return { appendChunk, complete, abort, reset };
    }

    function submitManualContextMessage() {
        if (!chatManualInput) {
            return;
        }

        const text = String(chatManualInput.value || '').trim();
        if (!text) {
            showFeedback?.('Type or speak a question first', 'error');
            return;
        }

        addChatMessage('voice-mic', text);
        addMonitorLog?.('info', 'manual-context-added', 'Manual question added', 'mic', {
            chars: text.length
        });
        showFeedback?.('Processing parallel /btw answer...', 'info');

        chatManualInput.value = '';
        autoResizeManualInput();
        updateManualComposerState();
        chatManualInput.focus();

        if (typeof onMessageSubmitted === 'function') {
            onMessageSubmitted(text);
        }
    }

    return {
        addChatMessage,
        updateChatMessageContent,
        createStreamingSession,
        formatResponse,
        autoResizeManualInput,
        submitManualContextMessage,
        updateManualComposerState,
        isChatNearBottom
    };
}
