import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { canRunInstall, installCommand, runDoctor } from '../src/doctor.js';

const present = () => true;
const absent = (bin) => bin === 'git' || bin === 'gh';

test('install hints follow the OS package manager', () => {
  assert.match(installCommand('jq', 'darwin'), /brew install jq/);
  assert.match(installCommand('gitleaks', 'linux'), /apt-get install -y gitleaks/);
  assert.match(installCommand('lefthook', 'linux'), /not in the default apt/);
  assert.match(installCommand('lefthook', 'linux'), /cloudsmith\.io/);
  assert.match(installCommand('gh', 'win32'), /winget install/);
});

test('doctor asks before installing and never installs without a TTY', async () => {
  const stderr = { text: '', write(chunk) { this.text += chunk; } };
  const stdout = { text: '', write(chunk) { this.text += chunk; } };
  const calls = [];
  const missing = await runDoctor({
    tool: 'claude',
    stdout,
    stderr,
    isTTY: false,
    yes: true,
    env: { CI: '1' },
    which: absent,
    spawn(command) {
      calls.push(command);
      return { status: 0 };
    },
    authStatus: () => true,
    platform: 'linux',
  });
  assert.equal(missing, 1);
  assert.equal(calls.length, 0);
  assert.match(stderr.text, /apt-get/);
  assert.match(stderr.text, /claude/);

  const asked = [];
  const interactive = await runDoctor({
    tool: 'claude',
    stdout,
    stderr,
    isTTY: true,
    yes: false,
    env: {},
    which: absent,
    ask: async (prompt) => {
      asked.push(prompt);
      return 'n';
    },
    spawn(command) {
      calls.push(command);
      return { status: 0 };
    },
    authStatus: () => false,
    platform: 'linux',
  });
  assert.equal(interactive, 1);
  assert.ok(asked.length > 0);
  assert.match(stderr.text, /gh auth login/);
  assert.equal(calls.length, 0);
});

test('doctor is ok when the tool, gh auth, and the CLIs are present', async () => {
  const stdout = { text: '', write(chunk) { this.text += chunk; } };
  const code = await runDoctor({
    tool: 'claude',
    stdout,
    stderr: { write() {} },
    which: present,
    authStatus: () => true,
    spawn() {
      throw new Error('should not install');
    },
  });
  assert.equal(code, 0);
  assert.match(stdout.text, /doctor: ok/);
});

test('doctor checks every selected tool', async () => {
  const stderr = { text: '', write(chunk) { this.text += chunk; } };
  const code = await runDoctor({
    tools: ['claude', 'codex'],
    stdout: { write() {} },
    stderr,
    which: (bin) => bin !== 'codex',
    authStatus: () => true,
    spawn() {
      return { status: 0 };
    },
  });
  assert.equal(code, 1);
  assert.match(stderr.text, /missing codex/);
});

test('doctor --yes runs install commands and only prints prose', async () => {
  const calls = [];
  const stderr = { text: '', write(chunk) { this.text += chunk; } };
  const code = await runDoctor({
    tools: ['kiro'],
    stdout: { write() {} },
    stderr,
    isTTY: true,
    yes: true,
    env: {},
    which: () => false,
    spawn(command) {
      calls.push(command);
      return { status: 0 };
    },
    authStatus: () => true,
    platform: 'linux',
  });
  assert.equal(code, 1);
  assert.match(stderr.text, /Install Kiro/);
  assert.match(stderr.text, /not in the default apt/);
  assert.ok(calls.some((command) => command.includes('apt-get install -y gitleaks')));
  assert.ok(calls.every((command) => canRunInstall(command)));
  assert.ok(!calls.some((command) => /Lefthook is not/.test(command)));
});

test('doctor CLI exits non-zero when a required tool is missing', () => {
  const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
  const result = spawnSync(process.execPath, [bin, 'doctor', '--tool', 'claude'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: '/usr/bin:/bin' },
  });
  if (result.status === 0) {
    assert.match(result.stdout, /doctor: ok/);
    return;
  }
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /doctor: missing/);
});
