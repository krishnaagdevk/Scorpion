const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const { installAntigravityCli, downloadScript, getInstallSource, getRunCommand } = require('../src/services/ai/antigravity-installer');

test('skips everything when agy is already installed', async () => {
  let downloaded = false;
  const result = await installAntigravityCli({
    isInstalled: async () => true,
    download: async () => { downloaded = true; return Buffer.from(''); }
  });
  assert.deepEqual(result, { success: true, alreadyInstalled: true });
  assert.equal(downloaded, false);
});

test('downloads the official script, runs it without a shell string, verifies, cleans up', async () => {
  let installed = false;
  let ran = null;
  const stages = [];
  const result = await installAntigravityCli({
    platform: 'win32',
    isInstalled: async () => installed,
    onProgress: (p) => stages.push(p.stage),
    download: async (url) => {
      assert.equal(url, 'https://antigravity.google/cli/install.ps1');
      return Buffer.from('echo hi');
    },
    run: async (plan) => {
      ran = plan;
      assert.equal(fs.readFileSync(plan.args.at(-1), 'utf8'), 'echo hi');
      installed = true;
    }
  });
  assert.deepEqual(result, { success: true, alreadyInstalled: false });
  assert.deepEqual(stages, ['downloading', 'installing', 'verifying', 'ready']);
  assert.equal(ran.cmd, 'powershell.exe');
  assert.ok(ran.args.includes('-File'));
  assert.equal(fs.existsSync(ran.args.at(-1)), false, 'temp script removed');
});

test('reports failure when agy is still missing after the installer ran', async () => {
  const result = await installAntigravityCli({
    isInstalled: async () => false,
    download: async () => Buffer.from('x'),
    run: async () => {}
  });
  assert.equal(result.success, false);
  assert.match(result.error, /agy/);
});

test('refuses non-official hosts and plain http', async () => {
  await assert.rejects(() => downloadScript('https://evil.example.com/install.ps1'), /Refusing/);
  await assert.rejects(() => downloadScript('http://antigravity.google/cli/install.sh'), /Refusing/);
});

test('picks the right script and runner per platform', () => {
  assert.equal(getInstallSource('linux').url, 'https://antigravity.google/cli/install.sh');
  assert.deepEqual(getRunCommand('/tmp/i.sh', 'darwin'), { cmd: 'bash', args: ['/tmp/i.sh'] });
});
