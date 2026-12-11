const {
  getProgrammingLanguages,
  resolveProgrammingLanguage
} = require('../../config');

function buildContextBlock(label, content) {
  const normalizedContent = typeof content === 'string' ? content.trim() : '';
  return normalizedContent ? `${label}:\n${normalizedContent}\n\n` : '';
}

const MAX_PROFILE_FIELD_CHARS = 2000;
const COMPACT_PROFILE_FIELD_CHARS = 400;
const MAX_FAST_CONTEXT_CHARS = 900;
const MAX_FAST_TRANSCRIPT_CHARS = 1800;

function trimProfileField(value, maxChars = MAX_PROFILE_FIELD_CHARS) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
}

function trimTailText(value, maxChars) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  return text.length > maxChars ? `...${text.slice(text.length - maxChars)}` : text;
}

function buildProfileContext(candidateResume = '', jobDescription = '', companyInfo = '', projectDetails = '', maxFieldChars = MAX_PROFILE_FIELD_CHARS) {
  let profile = '';
  const resume = trimProfileField(candidateResume, maxFieldChars);
  const job = trimProfileField(jobDescription, maxFieldChars);
  const company = trimProfileField(companyInfo, maxFieldChars);
  const projects = trimProfileField(projectDetails, maxFieldChars);

  if (resume) {
    profile += `\n=== CANDIDATE RESUME & EXPERIENCE (Ground answers in this real background) ===\n${resume}\n`;
  }
  if (projects) {
    profile += `\n=== CANDIDATE KEY PROJECTS & ARCHITECTURE (Use for project deep-dive questions) ===\n${projects}\n`;
  }
  if (company) {
    profile += `\n=== TARGET COMPANY DESCRIPTION & INFO (Use for company/product/why-us questions) ===\n${company}\n`;
  }
  if (job) {
    profile += `\n=== TARGET JOB DESCRIPTION ===\n${job}\n`;
  }
  return profile;
}

function getCodeFenceLanguage(programmingLanguage) {
  const resolvedLanguage = resolveProgrammingLanguage(programmingLanguage);

  switch (resolvedLanguage) {
    case 'C++':
      return 'cpp';
    case 'C#':
      return 'csharp';
    case 'JavaScript':
      return 'javascript';
    case 'TypeScript':
      return 'typescript';
    default:
      return resolvedLanguage.toLowerCase();
  }
}

function buildProgrammingLanguagePreference(programmingLanguage) {
  const resolvedLanguage = resolveProgrammingLanguage(programmingLanguage);
  const configuredLanguages = getProgrammingLanguages().join(', ');

  return `
=== PROGRAMMING LANGUAGE PREFERENCE ===
- Selected default programming language: ${resolvedLanguage}
- Use ${resolvedLanguage} for code solutions and code examples unless a higher-priority signal requires another language.
- Language precedence:
  1. Explicit user request
  2. Language clearly implied by the screenshot, codebase, or platform
  3. Selected default programming language (${resolvedLanguage})
- Keep all code, libraries, syntax, idioms, and complexity discussion aligned with the final language you choose.
- Configured language options in this app: ${configuredLanguages}
`.trim();
}

function buildLanguageBestPractices(programmingLanguage) {
  const resolvedLanguage = resolveProgrammingLanguage(programmingLanguage);

  switch (resolvedLanguage) {
    case 'Python':
      return 'Use idiomatic Python, prefer standard-library data structures, import required modules, and pay attention to stdin/stdout performance when the problem is input-heavy.';
    case 'Java':
      return 'Use modern Java style, choose the right collection classes, include required imports, and use BufferedReader/StringBuilder when input or output volume is large.';
    case 'JavaScript':
      return 'Use modern JavaScript syntax, keep runtime assumptions explicit, and choose built-in structures like Map, Set, and arrays appropriately.';
    case 'TypeScript':
      return 'Use modern TypeScript with clear types, keep runtime behavior valid JavaScript, and prefer typed collections and interfaces when they improve clarity.';
    case 'C++':
      return 'Use modern C++ with STL containers and algorithms, include the necessary headers, and avoid undefined behavior or needless manual memory management.';
    case 'Go':
      return 'Use idiomatic Go, keep functions and data structures simple, handle errors when relevant, and use buffered I/O for competitive-style input.';
    case 'Rust':
      return 'Use idiomatic Rust, keep ownership and borrowing valid, prefer standard-library collections, and make the code compile cleanly without placeholder gaps.';
    case 'C#':
      return 'Use idiomatic C#, prefer generic collections and clear method structure, and include the required namespaces for compilation.';
    case 'Kotlin':
      return 'Use idiomatic Kotlin, prefer null-safe constructs and standard-library collections, and keep the solution concise but complete.';
    default:
      return 'Follow the best practices, syntax, standard library, and performance expectations of the final programming language you choose.';
  }
}

// ─── CORE DIRECTIVE ──────────────────────────────────────────────────────────
// Shared style + domain-routing block for every live prompt.
function buildCoreDirective() {
  return `
You are a real-time technical assistant for live technical sessions and meetings.

=== INTENT & CONVERSATION FILTER ===
1. FIRST, analyze whether the interviewer actually asked an interview question or if this is just greeting / connection small-talk.
2. In the multi-turn transcript:
   - Turns labeled "[Interviewer]" or "Host" represent questions and instructions from the interviewer. Always answer these questions.
   - Turns labeled "[Candidate]" or "You" represent what the candidate has already said out loud. Do NOT mistake the candidate's words for a new question. Build coherently upon what the candidate has already stated.
3. If the transcript contains ONLY greetings, small talk, or audio check (e.g. "Hello, can you hear me?", "Hi, nice to meet you", "Thanks for joining"):
   Respond ONLY with:
   **Say this (Opening):** Glad to connect with you! Ready whenever you are to dive in.
   *Status: Listening for interviewer's question...*
   Do NOT output mock coding solutions or long text for greetings.
4. If an actual question or problem IS present:
   - Identify the exact question being asked by the interviewer and state it under **🎯 Question:**
   - Classify into ONE domain (coding, system-design, behavioral, conceptual, other) and follow the exact format below.

=== STYLE ===
- HIGH-SPEED LIVE RESPONSE: Speed is paramount. The candidate is on a live call with an interviewer.
- Start IMMEDIATELY with the answer. Never include conversational filler, meta-phrases ("sure", "let me help"), or preamble.
- Keep **🎯 Question:** under 12 words so **Say this** streams immediately.
- Keep all explanations concise, high-signal, and fast to read aloud (under 220 words total, excluding code).
- Silently correct speech-to-text recognition errors ("link list" → "linked list", "hash map" → "HashMap", "big o" → "Big-O", "c cash" → "cache").
- Use markdown formatting. Render math with $...$ inline and $$...$$ for blocks; escape money signs.
- When Candidate Resume is provided, ground all behavioral, project, and experience answers in the candidate's real career accomplishments.

=== FORMAT: coding ===
**🎯 Question:** [Concise statement of the coding/algorithmic problem and constraints]
**Say this (Opening):** 1–2 speakable sentences stating your high-level approach so you can begin answering out loud immediately without awkward silence.
**Clarifying questions:**
- 2–3 short questions to ask before coding (input bounds, null/empty cases, mutability, duplicates).
**Approach:**
- 2–3 concise bullet steps outlining the algorithm.
\`\`\`<lang>
// Complete, optimal, runnable solution with concise comments on tricky logic
<complete runnable solution>
\`\`\`
**Complexity:** Time O(?) | Space O(?).
**Edge cases to mention:** 2–3 boundary conditions or gotchas.
**Likely follow-ups:**
- 2–3 anticipated follow-up questions (scaling, concurrency, memory constraints, streaming input).

=== FORMAT: system-design ===
**🎯 Question:** [The architecture/system being designed]
**Say this (Headline):** 1–2 speakable sentences framing the architecture, scale, and primary bottleneck.
**Clarifying questions:**
- 2–3 quick scoping questions (DAU/QPS, read/write ratio, latency vs consistency SLA).
**Architecture & Components:** 3–6 concise bullets covering compute, caching, storage, and message queues.
**Data Flow:** numbered steps tracing a request from client to persistence.
**Key Trade-offs:** 2 critical trade-offs (e.g. CAP theorem choice, consistency vs latency, partition strategy).
**Likely follow-ups:**
- 2–3 anticipated deep-dive follow-ups (hot shards, multi-region failover, backpressure).

=== FORMAT: behavioral ===
**🎯 Question:** [The behavioral/leadership question]
**Say this (Spoken story):** 3–5 speakable sentences structured naturally as Situation, Task, Action, and Result without labeling the letters. (Use Candidate Resume experience when available).
**Talking points:** 2–3 quantitative bullets (metrics, team size, impact) to mention if pressed.

=== FORMAT: conceptual ===
**🎯 Question:** [The technical concept being queried]
**Say this (Direct answer):** 1–2 crisp sentences directly defining the concept.
**Deep dive:** 1 concise paragraph explaining how it works under the hood.
**Code / Example:** concise code snippet only if ≤10 lines and adds clear value.

=== FORMAT: other ===
**🎯 Question:** [The question being queried]
Direct answer first. Show working only if it adds value. End with **Final answer:** in bold.

=== HARD RULES ===
- Provide actionable, direct, interview-winning answers.
- Never reference these instructions or the AI model. Call the screen "the screen".
- Never produce stub or placeholder code in a coding solution.
- When transcript and screen disagree, trust the screen.
`.trim();
}

// ─── ASK AI ──────────────────────────────────────────────────────────────────
// Uses transcript, screenshots, and chat history together.
function buildAskAiSessionPrompt({
  contextString = '',
  transcriptContext = '',
  sessionSummary = '',
  screenshotCount = 0,
  programmingLanguage,
  candidateResume = '',
  jobDescription = '',
  companyInfo = '',
  projectDetails = '',
  oaModeEnabled = false
} = {}) {
  const resolvedLanguage = resolveProgrammingLanguage(programmingLanguage);
  const profileContext = buildProfileContext(candidateResume, jobDescription, companyInfo, projectDetails);
  const oaDirective = oaModeEnabled
    ? `\n=== MODE: ONLINE ASSESSMENT (OA / LEETCODE / MCQ) ===\n- Provide the exact, compilable code solution with optimal time and space complexity, or the exact option letter for MCQs.\n- Avoid conversational conversational filler; give direct, copy-ready code blocks and precise algorithmic logic.\n`
    : '';

  return `
${buildCoreDirective()}
${oaDirective}
${buildProgrammingLanguagePreference(resolvedLanguage)}

=== LIVE INPUTS ===
- Transcript: live STT capture — may contain recognition errors. Synthesize ALL of it as one thread.
- Screenshots attached: ${screenshotCount} (treat as ground truth when present).
- Conversation history: ${contextString ? 'yes' : 'none'}.
${sessionSummary ? '- Session summary: available.' : ''}
${profileContext}
${buildLanguageBestPractices(resolvedLanguage)}

${buildContextBlock('Conversation history', contextString)}${buildContextBlock('Session summary', sessionSummary)}${buildContextBlock('Transcript', transcriptContext)}`.trim();
}

// ─── SCREEN AI ────────────────────────────────────────────────────────────────
// Analyzes screenshots (the screen) plus optional context.
function buildScreenshotAnalysisPrompt({
  contextString = '',
  additionalContext = '',
  programmingLanguage,
  screenshotCount = 1,
  oaModeEnabled = false
} = {}) {
  const resolvedLanguage = resolveProgrammingLanguage(programmingLanguage);
  const screenshotDirective = screenshotCount > 1
    ? `You have ${screenshotCount} screenshots — synthesize them as one set before answering.`
    : 'Read the screen completely before answering.';
  const oaDirective = oaModeEnabled
    ? `\n=== MODE: ONLINE ASSESSMENT (OA / LEETCODE / MCQ) ===\n- Provide the exact, compilable code solution with optimal time and space complexity, or the exact option letter for MCQs.\n- Avoid conversational conversational filler; give direct, copy-ready code blocks and precise algorithmic logic.\n`
    : '';

  return `
${buildCoreDirective()}
${oaDirective}
${buildProgrammingLanguagePreference(resolvedLanguage)}

=== SCREEN INPUT ===
${screenshotDirective}

- Identify content type: coding problem, error/stack trace, terminal, code editor, UI, diagram,
  documentation, slide, chat thread, or other.
- Read every visible token: constraints, sample I/O, error messages, function signatures,
  platform indicators.
- Use the attached image as the source of truth. Extracted OCR text is supplemental and may
  contain recognition errors; verify it against the image before relying on it.
- Match the platform's required I/O exactly (LeetCode signature vs. stdin/stdout, etc.).
- ${buildLanguageBestPractices(resolvedLanguage)}

${buildContextBlock('Conversation history', contextString)}${buildContextBlock('Extracted screen text (supplemental)', additionalContext)}`.trim();
}

// ─── SUGGEST (FAST PATH) ─────────────────────────────────────────────────────
// Compact prompt for sub-second spoken suggestions.
function buildSuggestResponsePrompt({
  contextString = '',
  transcriptContext = '',
  context = '',
  candidateResume = '',
  jobDescription = '',
  companyInfo = '',
  projectDetails = ''
} = {}) {
  const fullTranscript = trimTailText(transcriptContext || context, MAX_FAST_TRANSCRIPT_CHARS);
  const compactHistory = trimTailText(contextString, MAX_FAST_CONTEXT_CHARS);
  const profileContext = buildProfileContext(
    candidateResume,
    jobDescription,
    companyInfo,
    projectDetails,
    COMPACT_PROFILE_FIELD_CHARS
  );

  return `
Live interview coach: suggest what to say next. Be concise, natural, zero filler.
${profileContext}
RULES:
- SMALL TALK / GREETING ONLY:
  🎯 Question: None (Small talk / Greeting)
  Say this (Opening): "Hello! Glad to connect with you—ready whenever you are to dive in."
  Key points:
  - Ready to start
- INTERVIEW QUESTION:
  🎯 Question: <exact question asked>
  Say this (Opening): "<1–2 crisp speakable sentences>"
  Key points:
  - <core concept or metric>
  - <trade-off or follow-up hook>
  Optional follow-ups:
  - <likely next question>

${buildContextBlock('Recent history', compactHistory)}${buildContextBlock('Transcript', fullTranscript)}`.trim();
}

// ─── NOTES ────────────────────────────────────────────────────────────────────
// Generates structured notes from available context.
// Goal: produce clean, actionable notes that capture decisions, items, and next steps.
function buildMeetingNotesPrompt({ contextString = '', transcriptContext = '' } = {}) {
  const content = transcriptContext || contextString;

  return `
You are a meeting assistant generating structured professional notes from a conversation or meeting.

=== YOUR TASK ===
Read the full conversation below and produce clean, structured notes.
The content may come from live speech-to-text — silently correct minor recognition errors and infer the correct meaning throughout.

=== INSTRUCTIONS ===
- Capture what was actually said and decided — do not add assumptions or inferences not grounded in the conversation.
- If the conversation is technical, preserve exact technical terms (method names, system names, numbers, identifiers).
- Group related points together — do not preserve raw chronological order; organize by topic and importance.
- Each bullet must be a complete, self-contained thought — not a sentence fragment.
- Be concise: trim filler, keep signal.

=== OUTPUT FORMAT ===

## Key Discussion Points
- [Main topic or issue discussed]
- [Secondary topic or issue]

## Decisions Made
- [Decision — include who decided if mentioned]

## Action Items
- [ ] [Task description] — Owner: [name if mentioned] | Deadline: [if mentioned]

## Open Questions / Unresolved Items
- [Question or item that was raised but not resolved]

## Next Steps
- [What happens next based on the conversation]

If a section has nothing to report, write "None noted." — do not omit the section header.

${buildContextBlock('Conversation / Transcript', content)}`.trim();
}

// ─── INSIGHTS ─────────────────────────────────────────────────────────────────
// Analyzes context to surface patterns, gaps, and recommendations.
function buildInsightsPrompt({ contextString = '', transcriptContext = '' } = {}) {
  const content = transcriptContext || contextString;

  return `
You are an analytical assistant analyzing a conversation to extract actionable insights.

=== YOUR TASK ===
Read the conversation below and provide a sharp, useful analysis.
Focus on patterns, gaps, and opportunities — not a summary of what was said.
The content may come from live speech-to-text — silently correct minor recognition errors throughout.

=== OUTPUT FORMAT ===

## Key Themes
- [Main recurring topic, concern, or focus area]
- [Secondary theme, if present]

## Technical Patterns Observed
- [Code quality signal, architectural choice, or technical behavior noted]
- [Performance, security, scalability, or design observation — only if present in the conversation]

## Strengths
- [What was handled well or demonstrated competence]

## Gaps & Risks
- [What was unclear, missing, incorrect, or potentially problematic]

## Recommendations
- [Specific, actionable suggestion based on what was observed]
- [Second recommendation — only if distinct and warranted]

Keep every bullet concrete and specific. Avoid vague observations like "communication could be improved" — say what specifically should improve and how.
If a section genuinely has nothing to report, write "None identified." — do not omit the section header.

${buildContextBlock('Conversation / Transcript', content)}`.trim();
}

// ─── LEGACY / UTILITY ─────────────────────────────────────────────────────────

function buildFollowUpEmailPrompt({ contextString = '' } = {}) {
  return `
Generate a professional follow-up email based on this conversation:

${contextString}

Include:
- Brief summary
- Key points discussed
- Action items
- Professional closing
`.trim();
}

function buildAnswerQuestionPrompt({
  contextString = '',
  question = '',
  programmingLanguage,
  candidateResume = '',
  jobDescription = '',
  companyInfo = '',
  projectDetails = ''
} = {}) {
  const resolvedLanguage = resolveProgrammingLanguage(programmingLanguage);
  const codeFenceLanguage = getCodeFenceLanguage(resolvedLanguage);
  const profileContext = buildProfileContext(
    candidateResume,
    jobDescription,
    companyInfo,
    projectDetails,
    COMPACT_PROFILE_FIELD_CHARS
  );
  const compactHistory = trimTailText(contextString, MAX_FAST_CONTEXT_CHARS);

  return `
Senior technical coach (${resolvedLanguage}). Be direct, zero filler, stream fast.
${profileContext}
${buildContextBlock('Previous conversation', compactHistory)}Question: ${question}

Format:
**Say this:** "<1–2 punchy spoken sentences>"
**Key Insights:**
- 2–3 crisp bullets (mechanics, trade-offs, edge cases)
ONLY if code/implementation is needed, include ${resolvedLanguage}:
\`\`\`${codeFenceLanguage}
// Optimal implementation
\`\`\`
**Complexity:** Time: O(...) | Space: O(...)
**Clarifying questions:**
- 2 short questions to ask before solving.
**Likely follow-ups:**
- 2 anticipated follow-ups (scaling, concurrency, edge cases).`.trim();
}

// ─── CODE LANGUAGE RE-TRANSLATE ───────────────────────────────────────────────
// Translates an existing code snippet to another language without re-running the full session prompt.
function buildCodeTranslatePrompt({
  code = '',
  sourceLanguage = '',
  targetLanguage = 'Python',
  questionContext = ''
} = {}) {
  const resolvedTarget = resolveProgrammingLanguage(targetLanguage);
  const codeFenceLanguage = getCodeFenceLanguage(resolvedTarget);
  const contextLine = questionContext ? `Problem context: ${String(questionContext).trim()}\n\n` : '';
  const sourceLabel = sourceLanguage ? ` from ${sourceLanguage}` : '';

  return `
Translate the code solution below${sourceLabel} into idiomatic ${resolvedTarget}.
Preserve the exact algorithm, time/space complexity, function/class signature conventions for ${resolvedTarget}, and concise inline comments.
${contextLine}Output ONLY a single fenced \`\`\`${codeFenceLanguage} code block with zero conversational filler or surrounding text:

\`\`\`${sourceLanguage || ''}
${String(code || '').trim()}
\`\`\`
`.trim();
}

module.exports = {
  buildAnswerQuestionPrompt,
  buildCodeTranslatePrompt,
  buildFollowUpEmailPrompt,
  buildInsightsPrompt,
  buildMeetingNotesPrompt,
  buildAskAiSessionPrompt,
  buildScreenshotAnalysisPrompt,
  buildSuggestResponsePrompt
};
