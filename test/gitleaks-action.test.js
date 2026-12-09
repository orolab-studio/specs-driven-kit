import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const actionFile = path.join(root, 'templates/github/actions/gitleaks/action.yml');
const action = fs.readFileSync(actionFile, 'utf8');

// The `run: |` body of the composite step with this name.
function stepScript(name) {
  const lines = action.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `step ${name}`);
  const runAt = lines.findIndex((line, index) => index > start && line.trim() === 'run: |');
  const indent = lines[runAt + 1].length - lines[runAt + 1].trimStart().length;
  const body = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() && line.length - line.trimStart().length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n');
}

function runStep(name, env, cwd) {
  const dir = cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-'));
  const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-s-')), 'step.sh');
  fs.writeFileSync(script, stepScript(name));
  return spawnSync('bash', [script], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
}

test('gitleaks action: pinned version, cache keyed on version and platform, download only on a miss', () => {
  assert.match(action, /using: composite/);
  for (const input of ['version', 'base-ref', 'config', 'args']) assert.match(action, new RegExp(`\\n  ${input}:\\n`));
  assert.match(action, /version:\n(?:.*\n){2}\s+default: '\d+\.\d+\.\d+'/);
  assert.match(action, /uses: actions\/cache@[0-9a-f]{40} # v/);
  assert.match(action, /key: gitleaks-\$\{\{ inputs\.version \}\}-\$\{\{ steps\.tool\.outputs\.platform \}\}/);
  assert.match(action, /- name: download gitleaks \(cache miss\)\n\s+if: steps\.cache\.outputs\.cache-hit != 'true'/);
  assert.match(action, /checksums\.txt/);
  assert.doesNotMatch(action, /uses: gitleaks\/gitleaks-action/);
  const ci = fs.readFileSync(path.join(root, 'templates/github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /uses: \.\/\.github\/actions\/gitleaks\n\s+with:\n\s+base-ref: \$\{\{ github\.event\.pull_request\.base\.ref \}\}/);
  assert.match(ci, /fetch-depth: 0/);
  assert.doesNotMatch(ci, /gitleaks\/gitleaks-action/);
});

test('gitleaks action: platform step maps runners and rejects bad input', () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-o-')), 'out');
  const ok = runStep('resolve gitleaks platform', { GITHUB_OUTPUT: out, RUNNER_OS: 'macOS', RUNNER_ARCH: 'ARM64', RUNNER_TOOL_CACHE: '/opt/tc', VERSION: '8.30.1' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(fs.readFileSync(out, 'utf8'), /platform=darwin_arm64\ndir=\/opt\/tc\/gitleaks\/8\.30\.1\/darwin_arm64/);
  assert.notEqual(runStep('resolve gitleaks platform', { GITHUB_OUTPUT: out, RUNNER_OS: 'Windows', RUNNER_ARCH: 'X64', VERSION: '8.30.1' }).status, 0);
  assert.notEqual(runStep('resolve gitleaks platform', { GITHUB_OUTPUT: out, RUNNER_OS: 'Linux', RUNNER_ARCH: 'X64', VERSION: '8.30.1; rm -rf /' }).status, 0);
});

test('gitleaks action: download verifies the release checksum', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-d-'));
  const src = path.join(work, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'gitleaks'), '#!/bin/sh\necho 8.30.1\n', { mode: 0o755 });
  const archive = path.join(work, 'gitleaks_8.30.1_linux_x64.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', src, 'gitleaks']);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  const stubs = path.join(work, 'bin');
  fs.mkdirSync(stubs);
  // curl stub: serves the archive and a checksums file from $SUMS.
  fs.writeFileSync(
    path.join(stubs, 'curl'),
    `#!/bin/bash\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2;; -*) shift;; *) url="$1"; shift;; esac; done\ncase "$url" in *checksums.txt) printf '%s\\n' "$SUMS" > "$out";; *) cp "${archive}" "$out";; esac\n`,
    { mode: 0o755 },
  );
  const env = (sums, dir) => ({ PATH: `${stubs}:${process.env.PATH}`, VERSION: '8.30.1', PLATFORM: 'linux_x64', DIR: dir, SUMS: sums });
  const good = path.join(work, 'tool-good');
  const ok = runStep('download gitleaks (cache miss)', env(`${sha}  gitleaks_8.30.1_linux_x64.tar.gz\n${'0'.repeat(64)}  other.tar.gz`, good));
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(path.join(good, 'gitleaks')));
  const bad = path.join(work, 'tool-bad');
  const tampered = runStep('download gitleaks (cache miss)', env(`${'f'.repeat(64)}  gitleaks_8.30.1_linux_x64.tar.gz`, bad));
  assert.notEqual(tampered.status, 0);
  assert.match(tampered.stderr, /checksum mismatch/);
  assert.equal(fs.existsSync(path.join(bad, 'gitleaks')), false);
  const missing = runStep('download gitleaks (cache miss)', env(`${sha}  other.tar.gz`, path.join(work, 'tool-none')));
  assert.match(missing.stderr, /no checksum/);
});

test('gitleaks action: scan flags, PR range, config and extra args', () => {
  const stubs = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-b-'));
  const log = path.join(stubs, 'args');
  fs.writeFileSync(path.join(stubs, 'gitleaks'), `#!/bin/sh\nprintf '%s\\n' "$@" > ${log}\nexit "\${STUB_EXIT:-0}"\n`, { mode: 0o755 });
  const scan = (env, cwd) => {
    const result = runStep('scan commits', { PATH: `${stubs}:${process.env.PATH}`, BASE_REF: '', CONFIG: '', ARGS: '', ...env }, cwd);
    return { ...result, args: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] };
  };
  const full = scan({});
  assert.equal(full.status, 0, full.stderr);
  assert.deepEqual(full.args, ['git', '--ignore-gitleaks-allow', '--redact', '--no-banner', '--verbose']);
  const ranged = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-g-'));
  const rgit = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: ranged });
  rgit('init', '-q');
  rgit('commit', '-q', '--allow-empty', '-m', 'base');
  for (const name of ['develop', 'main']) rgit('update-ref', `refs/remotes/origin/${name}`, 'HEAD');
  assert.ok(scan({ BASE_REF: 'develop' }, ranged).args.includes('--log-opts=origin/develop..HEAD'));
  assert.ok(scan({ BASE_REF: 'origin/main' }, ranged).args.includes('--log-opts=origin/main..HEAD'));
  const withToml = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-c-'));
  fs.writeFileSync(path.join(withToml, '.gitleaks.toml'), '[extend]\nuseDefault = true\n');
  assert.deepEqual(scan({}, withToml).args.slice(-2), ['--config', '.gitleaks.toml']);
  assert.deepEqual(scan({ CONFIG: 'ci/leaks.toml' }, withToml).args.slice(5, 7), ['--config', 'ci/leaks.toml']);
  assert.deepEqual(scan({ ARGS: '--max-target-megabytes 5' }).args.slice(-2), ['--max-target-megabytes', '5']);
  assert.equal(scan({ STUB_EXIT: '1' }).status, 1, 'a leak fails the step');
});

test('gitleaks action: real CLI finds a leak in the PR range only', { skip: spawnSync('gitleaks', ['version']).status !== 0 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-r-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(runStep('scan commits', { BASE_REF: 'main', CONFIG: '', ARGS: '' }, dir).status, 0);
  // A made-up GitHub token, generated here so the repo itself holds no secret-shaped string.
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const fake = [...crypto.randomBytes(36)].map((byte) => alphabet[byte % alphabet.length]).join('');
  fs.writeFileSync(path.join(dir, 'b.txt'), `token = "ghp_${fake}"\n`);
  git('add', '.');
  git('commit', '-qm', 'leak');
  assert.equal(runStep('scan commits', { BASE_REF: 'main', CONFIG: '', ARGS: '' }, dir).status, 1);
});

test('setup installs the gitleaks action, records it, and keeps it when your CI stays canonical', () => {
  const run = (dir, args) => spawnSync(process.execPath, [bin, ...args, '--dir', dir], { encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1', PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` } });
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-i-'));
  spawnSync('git', ['init', '-q', fresh]);
  assert.equal(run(fresh, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']).status, 0);
  const rel = '.github/actions/gitleaks/action.yml';
  assert.equal(fs.readFileSync(path.join(fresh, rel), 'utf8'), action);
  assert.ok(JSON.parse(fs.readFileSync(path.join(fresh, 'specs-driven/manifest.json'), 'utf8')).files[rel]);
  const theirs = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-glk-t-'));
  spawnSync('git', ['init', '-q', theirs]);
  fs.mkdirSync(path.join(theirs, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(theirs, '.github/workflows/test.yml'), 'on: [push]\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: npm test\n');
  const out = run(theirs, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.match(out.stdout, /overlap to settle \(ci\)/);
  assert.equal(fs.existsSync(path.join(theirs, '.github/workflows/ci.yml')), false);
  assert.ok(fs.existsSync(path.join(theirs, rel)), 'the action is there to add to your own CI');
});
