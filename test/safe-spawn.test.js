const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { planSpawn } = require('../src/services/ai/safe-spawn');

const EVIL = 'hello" & calc.exe & echo "';

test('non-wrapper commands pass the prompt as an argv entry with no shell', () => {
  const plan = planSpawn(process.execPath, ['--flag'], EVIL);
  assert.equal(plan.shell, false);
  assert.deepEqual(plan.args, ['--flag', EVIL]);
  assert.equal(plan.stdin, null);
});

test('.cmd wrappers get the prompt on stdin, never on the command line', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-spawn-'));
  const wrapper = path.join(dir, 'agent tool.cmd');
  fs.writeFileSync(wrapper, '@echo off\n');
  try {
    const plan = planSpawn(wrapper, ['--print'], EVIL);
    assert.equal(plan.shell, true);
    assert.deepEqual(plan.args, ['--print']);
    assert.equal(plan.stdin, EVIL);
    assert.equal(plan.command, `"${wrapper}"`);

    assert.throws(() => planSpawn(wrapper, ['--x & calc'], 'hi'), /metacharacters/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
