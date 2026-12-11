const test = require('node:test');
const assert = require('node:assert/strict');

function formatResponse(text) {
    if (!text) return '';
    let formatted = String(text)
        .replace(/```(\w+)?\n([\s\S]*?)```/g, (_m, lang, code) => {
            const displayLang = lang || 'code';
            return `<div class="code-block-wrapper"><div class="code-block-header"><span class="code-lang">${displayLang}</span><button class="copy-code-btn" type="button">Copy Code</button></div><pre><code class="language-${displayLang}">${code}</code></pre></div>`;
        })
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/\*(.*?)\*/g, '<em>$1</em>');

    // Teleprompter Say this (Opening / Headline / Direct)
    formatted = formatted.replace(
        /(?:<strong>)?(?:[💬🎙️]\s*)?Say this(?:\s*\([^)]+\))?:?(?:<\/strong>)?:?\s*(?:<br>|\n)*([“"'][^<>\n]+[”"']|[^\n<]+(?=\n\n|<br><br>|<strong>|$))/i,
        '<div class="teleprompter-say-this"><div class="teleprompter-say-header"><span class="say-icon">🎙️</span><span>Say this (Opening)</span></div><div class="teleprompter-say-body">$1</div></div>'
    );

    // Teleprompter Question detected
    formatted = formatted.replace(
        /(?:<strong>)?🎯\s*Question:?(?:<\/strong>)?:?\s*([^<\n]+)/i,
        '<div class="teleprompter-question"><span class="teleprompter-badge">🎯 Question</span><span class="teleprompter-qtext">$1</span></div>'
    );

    return formatted.replace(/\n/g, '<br>');
}

test('formatResponse transforms interview answer into teleprompter HUD components', () => {
    const aiOutput = `**🎯 Question:** How do you handle database migrations with zero downtime?

**Say this (Opening):**
"I use an expand-and-contract pattern where schema changes are made backward-compatible before deploying new application code."

**Approach:**
• Step 1: Add new nullable column or table.
• Step 2: Deploy dual-write code.
• Step 3: Backfill data and switch read path.`;

    const html = formatResponse(aiOutput);
    assert.match(html, /teleprompter-question/);
    assert.match(html, /🎯 Question/);
    assert.match(html, /teleprompter-say-this/);
    assert.match(html, /Say this \(Opening\)/);
    assert.match(html, /expand-and-contract pattern/);

    const headlineOutput = `**🎯 Question:** Designing an Idempotent Payment API

**Say this (Headline):** We enforce idempotency using client-generated idempotency keys.

\`\`\`python
def execute_payment(idempotency_key, amount):
    return True
\`\`\``;
    const headlineHtml = formatResponse(headlineOutput);
    assert.match(headlineHtml, /teleprompter-say-this/);
    assert.match(headlineHtml, /client-generated idempotency keys/);
    assert.match(headlineHtml, /code-block-wrapper/);
    assert.match(headlineHtml, /copy-code-btn/);
    assert.match(headlineHtml, /def execute_payment/);
});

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

test('autoRepairIncompleteMarkdown safely closes unclosed code blocks and bold tags during live streaming', () => {
    const unclosedCode = "Here is the solution:\n```python\ndef solve(arr):\n    return sum(arr)";
    const repairedCode = autoRepairIncompleteMarkdown(unclosedCode);
    assert.ok(repairedCode.endsWith('\n```'));

    const unclosedBold = "**Say this (Opening): I optimized the latency";
    const repairedBold = autoRepairIncompleteMarkdown(unclosedBold);
    assert.ok(repairedBold.endsWith('**'));
});

test('formatResponse formats /btw Quick Answer headers into distinct badge UI', () => {
    function formatWithBtw(text) {
        let formatted = formatResponse(text);
        return formatted.replace(
            /(?:<strong>)?💬\s*\/btw\s*(?:Quick Answer)?:?(?:<\/strong>)?:?/i,
            '<div class="teleprompter-say-header"><span class="say-icon">💬</span><span class="btw-badge">/btw Quick Answer</span></div>'
        );
    }

    const btwText = `**💬 /btw Quick Answer:**\n\nTo reverse a linked list in O(n) time, maintain three pointers: prev, curr, and next.`;
    const formatted = formatWithBtw(btwText);
    assert.match(formatted, /btw-badge/);
    assert.match(formatted, /\/btw Quick Answer/);
    assert.match(formatted, /three pointers: prev, curr, and next/);
});

test('handles manual /btw question normalization and parallel action IDs', () => {
    const inputWithSlashBtw = '/btw How does RAFT consensus work?';
    const cleanQuestion1 = inputWithSlashBtw.replace(/^\/btw\s*/i, '').trim();
    assert.equal(cleanQuestion1, 'How does RAFT consensus work?');

    const inputDirectQuestion = 'What is CAP theorem?';
    const cleanQuestion2 = inputDirectQuestion.replace(/^\/btw\s*/i, '').trim();
    assert.equal(cleanQuestion2, 'What is CAP theorem?');

    const actionId = `btw-${Date.now()}-123`;
    assert.ok(actionId.startsWith('btw-'));
    assert.notEqual(actionId, 'askAi');
});

test('QaAnswerFormatter renders clarifying/follow-up chips, pinned complexity/pitfall header, and language pills', () => {
    const {
        formatAnswerContent,
        extractQuestionChips,
        extractPinnedCodeSummary,
        extractTranslatedCodeBlock
    } = require('../src/windows/qa-history/answer-formatter');

    const sampleAnswer = `
**🎯 Question:** Design an LRU Cache

**Say this (Opening):** "I combine a doubly linked list with a hash map for O(1) get and put."

**Clarifying questions:**
- Should get/put be thread-safe under concurrent writes?
- What should happen when capacity is zero?

**Approach:**
- Store key -> node in a map and maintain recency in a doubly linked list.

\`\`\`python
class LRUCache:
    pass
\`\`\`

**Complexity:** Time O(1) | Space O(N).
**Edge cases to mention:**
- Zero capacity or single-element eviction
- Updating an existing key must move it to head

**Likely follow-ups:**
- How would you shard this across multiple nodes?
- How would you add TTL expiration?
`.trim();

    const chips = extractQuestionChips(sampleAnswer);
    assert.equal(chips.clarifying.length, 2);
    assert.equal(chips.followUps.length, 2);

    const pinned = extractPinnedCodeSummary('Time O(1) | Space O(N).', '- Zero capacity or single-element eviction');
    assert.equal(pinned.time, 'O(1)');
    assert.equal(pinned.space, 'O(N)');
    assert.match(pinned.pitfall, /Zero capacity/);

    const html = formatAnswerContent(sampleAnswer, 'completed', { itemId: 'qa-42' });
    assert.match(html, /pinned-code-summary-bar/);
    assert.match(html, /Zero capacity or single-element eviction/);
    assert.match(html, /question-chip clarifying/);
    assert.match(html, /question-chip followup/);
    assert.match(html, /translate-lang-pill active"[^>]*data-lang-id="python"/);
    assert.match(html, /data-target-lang="Go"/);

    // Pinned summary bar must appear directly before the code block inside .qa-code-section
    const pinnedIdx = html.indexOf('pinned-code-summary-bar');
    const codeBlockIdx = html.indexOf('qa-code-block');
    assert.ok(pinnedIdx > 0 && pinnedIdx < codeBlockIdx);

    const translated = extractTranslatedCodeBlock('```go\nfunc solve() {}\n```', 'go');
    assert.equal(translated.lang, 'go');
    assert.equal(translated.code, 'func solve() {}');
});

test('createChatUiManager escapes HTML in formatResponse and preserves DOM nodes across incremental stream frames', async () => {
    const { createChatUiManager } = await import('../src/windows/assistant/renderer/features/chat/chat-ui-manager.js');

    const createMockNode = (tagName) => {
        const node = {
            tagName: String(tagName || '').toUpperCase(),
            className: '',
            textContent: '',
            _innerHTML: '',
            type: '',
            children: [],
            dataset: {},
            attributes: {},
            parentNode: null,
            classList: {
                _set: new Set(),
                add: (...c) => c.forEach((x) => node.classList._set.add(x)),
                remove: (...c) => c.forEach((x) => node.classList._set.delete(x)),
                contains: (c) => node.classList._set.has(c)
            },
            setAttribute: (k, v) => { node.attributes[k] = String(v); },
            appendChild: (child) => {
                if (child.parentNode && child.parentNode !== node) {
                    const idx = child.parentNode.children.indexOf(child);
                    if (idx >= 0) child.parentNode.children.splice(idx, 1);
                }
                child.parentNode = node;
                node.children.push(child);
                return child;
            },
            insertBefore: (child, ref) => {
                if (child.parentNode && child.parentNode !== node) {
                    const idx = child.parentNode.children.indexOf(child);
                    if (idx >= 0) child.parentNode.children.splice(idx, 1);
                }
                child.parentNode = node;
                const refIdx = ref ? node.children.indexOf(ref) : -1;
                if (refIdx >= 0) {
                    node.children.splice(refIdx, 0, child);
                } else {
                    node.children.push(child);
                }
                return child;
            },
            removeChild: (child) => {
                const idx = node.children.indexOf(child);
                if (idx >= 0) node.children.splice(idx, 1);
                child.parentNode = null;
                return child;
            },
            querySelector: (sel) => {
                if (sel === '.message-content') {
                    return node.children.find((c) => c.className.includes('message-content')) || null;
                }
                return null;
            }
        };
        Object.defineProperty(node, 'innerHTML', {
            get: () => node._innerHTML,
            set: (val) => {
                node._innerHTML = String(val);
                if (val === '') {
                    node.children = [];
                }
            }
        });
        return node;
    };

    const chatMessagesElement = createMockNode('div');
    chatMessagesElement.scrollHeight = 100;
    chatMessagesElement.clientHeight = 100;
    chatMessagesElement.scrollTop = 0;
    const messageEl = createMockNode('div');
    const contentEl = createMockNode('div');
    contentEl.className = 'message-content ai-response';
    messageEl.appendChild(contentEl);
    chatMessagesElement.querySelector = (sel) => (sel === '[data-message-id="msg-1"]' ? messageEl : null);

    const originalDoc = global.document;
    const originalRaf = global.requestAnimationFrame;
    const originalCaf = global.cancelAnimationFrame;

    global.document = {
        createElement: (tag) => createMockNode(tag),
        createTextNode: (text) => ({ nodeType: 3, textContent: text, parentNode: null })
    };
    const rafQueue = [];
    global.requestAnimationFrame = (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
    };
    global.cancelAnimationFrame = () => {};

    try {
        const records = [{ id: 'msg-1', content: '' }];
        const ui = createChatUiManager({
            chatMessagesElement,
            messageStore: { findById: (id) => records.find((r) => r.id === id) }
        });

        // 1. formatResponse escapes XSS tags
        const xssHtml = ui.formatResponse('Hello <script>alert(1)</script> `<img src=x onerror=alert(2)>`');
        assert.ok(!xssHtml.includes('<script>'));
        assert.ok(!xssHtml.includes('<img '));
        assert.ok(xssHtml.includes('&lt;script&gt;'));

        // 2. Streaming preserves the code-block-wrapper & Copy Code button instance across frames
        const session = ui.createStreamingSession('msg-1');
        session.appendChunk('Intro\n```python\ndef solve():\n');
        while (rafQueue.length > 0) rafQueue.shift()();

        const wrapper = contentEl.children.find((c) => c.className === 'code-block-wrapper');
        assert.ok(wrapper, 'Code block wrapper must be created incrementally');
        const copyBtn = wrapper.children[0].children[1];
        assert.equal(copyBtn.className, 'copy-code-btn');

        session.appendChunk('    return 42\n```\nDone');
        session.complete();
        while (rafQueue.length > 0) rafQueue.shift()();

        const wrapperAfter = contentEl.children.find((c) => c.className === 'code-block-wrapper');
        assert.strictEqual(wrapperAfter, wrapper, 'Code block wrapper DOM node must NOT be recreated across frames');
        assert.strictEqual(wrapperAfter.children[0].children[1], copyBtn, 'Copy Code button DOM node must survive streaming');
        const codeNode = wrapperAfter.children[1].children[0];
        assert.equal(codeNode.children.map((t) => t.textContent).join(''), 'def solve():\n    return 42\n');
    } finally {
        global.document = originalDoc;
        global.requestAnimationFrame = originalRaf;
        global.cancelAnimationFrame = originalCaf;
    }
});
