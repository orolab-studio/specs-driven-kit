import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { sdkWrapper } from '../src/scaffold.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-robust-bin-'));
for (const name of ['claude', 'codex', 'kiro', 'cursor', 'gh', 'jq', 'gitleaks', 'lefthook']) {
  fs.writeFileSync(path.join(stubDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}
const env = { ...process.env, SDK_SKIP_GH: '1', PATH: `${stubDir}:${process.env.PATH}` };
const tmp = (name = 'r') => fs.mkdtempSync(path.join(os.tmpdir(), `sdk-robust-${name}-`));
const run = (args, extra = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...env, ...extra } });

test('scripts/sdk passes the kit exit code through and blames the network only for other codes', () => {
  for (const wrapper of [sdkWrapper(''), sdkWrapper('0123456789abcdef0123456789abcdef01234567')]) {
    const dir = tmp('wrap');
    const file = path.join(dir, 'sdk');
    fs.writeFileSync(file, wrapper);
    const fake = path.join(dir, 'bin');
    fs.mkdirSync(fake);
    fs.writeFileSync(path.join(fake, 'npx'), '#!/bin/sh\necho "kit ran: $*"\nexit "$STUB_CODE"\n', { mode: 0o755 });
    for (const code of [0, 1, 2, 130]) {
      const result = spawnSync('bash', [file, 'check'], { encoding: 'utf8', env: { ...process.env, PATH: `${fake}:${process.env.PATH}`, STUB_CODE: String(code) } });
      assert.equal(result.status, code, `exit ${code} passes through`);
      assert.match(result.stdout, /kit ran: --yes .* check/);
      assert.doesNotMatch(result.stderr, /Could not run/, `no network hint for exit ${code}`);
    }
    const broken = spawnSync('bash', [file, 'check'], { encoding: 'utf8', env: { ...process.env, PATH: `${fake}:${process.env.PATH}`, STUB_CODE: '7' } });
    assert.equal(broken.status, 7);
    assert.match(broken.stderr, /Could not run .*\(exit 7\)/);
  }
});

const hasScript = spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;

test('sdk doctor on a terminal asks instead of crashing', { skip: !hasScript }, () => {
  const dir = tmp('doctor');
  spawnSync('git', ['init', '-q', dir]);
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  // gitleaks missing, so doctor offers to install it; answer no.
  const noGitleaks = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-robust-path-'));
  for (const name of ['claude', 'gh', 'jq', 'lefthook']) fs.writeFileSync(path.join(noGitleaks, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(bin)} doctor --dir ${JSON.stringify(dir)}`;
  const result = spawnSync('script', ['-qfec', command, '/dev/null'], {
    input: 'n\n',
    encoding: 'utf8',
    timeout: 30000,
    env: { ...env, PATH: `${noGitleaks}:${path.dirname(process.execPath)}:/usr/bin:/bin` },
  });
  assert.doesNotMatch(result.stdout, /is not defined|TypeError/);
  assert.match(result.stdout, /gitleaks/);
});

test('file system errors exit 1 with the message, not a TypeError from process.exit', () => {
  if (process.getuid?.() === 0) return;
  const dir = tmp('ro');
  spawnSync('git', ['init', '-q', dir]);
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# mine\n');
  fs.chmodSync(path.join(dir, 'CLAUDE.md'), 0o444);
  const result = run(['setup', '--yes', '--tool', 'claude', '--dir', dir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EACCES: permission denied/);
  assert.doesNotMatch(result.stderr, /ERR_INVALID_ARG_TYPE|\n\s+at /);
  assert.equal(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), '# mine\n');
});

test('sdk phase rejects a typo instead of silently clearing the phase', () => {
  const dir = tmp('phase');
  assert.equal(run(['phase', 'ask', '--dir', dir]).status, 0);
  const typo = run(['phase', 'test', '--dir', dir]);
  assert.equal(typo.status, 2);
  assert.match(typo.stderr, /Unknown phase: test\. Use ask, tests, init, or clear/);
  assert.equal(fs.readFileSync(path.join(dir, '.sdk/phase'), 'utf8'), 'ask\n', 'phase kept');
  assert.equal(run(['phase', 'clear', '--dir', dir]).status, 0);
  assert.equal(fs.existsSync(path.join(dir, '.sdk/phase')), false);
});

test('-v prints the version and --help lists the everyday commands', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(run(['-v']).stdout.trim(), pkg.version);
  const help = run(['--help']).stdout;
  for (const word of ['status', 'check', 'doctor', 'audit', 'decide', 'modules', '--decide', '--dry-run', '--yes']) {
    assert.ok(help.includes(word), `help mentions ${word}`);
  }
});

test('an id with a slash is reported as a bad id, not as a missing directory', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-slash-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"a"}\n');
  const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
  const run = (args) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(run(['setup', '--yes', '--tool', 'claude']).status, 0);
  for (const command of ['change', 'validate', 'apply', 'archive']) {
    const result = run([command, 'a/b']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /kebab-case: a\/b/, `${command}: ${result.stderr}`);
    assert.doesNotMatch(result.stderr, /Directory not found/);
  }
  assert.match(run(['setup', 'nope/dir']).stderr, /Directory not found/);
});
