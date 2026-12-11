'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// cmd.exe metacharacters (plus quotes/newlines). Node does not quote args when
// shell:true, so any of these in an argument can break out of the command.
const SHELL_META = /[&|<>^%"`\r\n]/;

const AGENT_WORKSPACE = path.join(os.tmpdir(), 'scorpion-agent-workspace');

function isCmdWrapper(cmdPath, platform = process.platform) {
  return platform === 'win32' && /\.(cmd|bat)$/i.test(String(cmdPath || ''));
}

// Find the real file for a bare command name on Windows (codex -> codex.cmd).
function resolveWindowsCommand(cmd, env = process.env) {
  if (process.platform !== 'win32' || !cmd) return cmd;
  if (/[\\/]/.test(cmd) && fs.existsSync(cmd)) return cmd;
  const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const hasExt = exts.some((ext) => cmd.toLowerCase().endsWith(ext.toLowerCase()));
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of hasExt ? [''] : exts) {
      const candidate = path.join(dir, cmd + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch (_) { /* keep looking */ }
    }
  }
  return cmd;
}

// Decide how to launch `cmd`. Prompts (untrusted: transcripts, OCR text) never
// reach a shell command line: when a shell is unavoidable (.cmd/.bat wrapper)
// the prompt travels on stdin instead of argv.
function planSpawn(cmd, baseArgs, prompt) {
  const command = resolveWindowsCommand(cmd);
  const args = Array.isArray(baseArgs) ? baseArgs.map(String) : [];

  if (!isCmdWrapper(command)) {
    return { command, args: prompt == null ? args : [...args, prompt], shell: false, stdin: null };
  }

  if (SHELL_META.test(command.replace(/^"|"$/g, '')) || args.some((a) => SHELL_META.test(a))) {
    throw new Error('Refusing to launch CLI: command or arguments contain shell metacharacters.');
  }
  return {
    command: /\s/.test(command) ? `"${command}"` : command,
    args,
    shell: true,
    stdin: prompt == null ? null : String(prompt)
  };
}

// Environment for child CLIs: the user's own tool credentials (OPENAI_API_KEY...)
// stay, Scorpion's own secrets and Node injection hooks do not.
const STRIPPED_ENV = /^(GEMINI_API_KEY|ASSEMBLY_AI_API_KEY|NODE_OPTIONS|ELECTRON_RUN_AS_NODE|SCORPION_.*)$/i;

function buildChildEnv(extra = {}, base = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (!STRIPPED_ENV.test(key)) env[key] = value;
  }
  return { ...env, ...extra };
}

function ensureAgentWorkspace() {
  fs.mkdirSync(AGENT_WORKSPACE, { recursive: true, mode: 0o700 });
  return AGENT_WORKSPACE;
}

module.exports = { AGENT_WORKSPACE, buildChildEnv, SHELL_META, ensureAgentWorkspace, isCmdWrapper, planSpawn, resolveWindowsCommand };
