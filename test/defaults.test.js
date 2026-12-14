import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-def-bin-'));
for (const name of ['claude', 'codex', 'kiro', 'cursor', 'gh', 'jq', 'gitleaks', 'lefthook']) {
  fs.writeFileSync(path.join(stubDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}
const env = { ...process.env, SDK_SKIP_GH: '1', PATH: `${stubDir}:${process.env.PATH}` };
const run = (args, cwd) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env, cwd });
const repo = (branch = 'main') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-def-'));
  execFileSync('git', ['init', '-q', '-b', branch, dir]);
  return dir;
};
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');

test('ci.yml runs on the repo default branch, and the ruleset draft does not guess the target/checks', () => {
  for (const branch of ['master', 'trunk', 'main']) {
    const dir = repo(branch);
    assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]).status, 0);
    assert.match(read(dir, '.github/workflows/ci.yml'), new RegExp(`push:\\n    branches: \\[${branch}\\]`));
  }
  const dir = repo('feature-x');
  run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]);
  assert.match(read(dir, '.github/workflows/ci.yml'), /branches: \[main\]/, 'a feature branch does not become the default');
  const draft = JSON.parse(read(dir, 'specs-driven/ruleset.json'));
  assert.equal(draft.enforcement, 'disabled');
  assert.deepEqual(draft.conditions.ref_name.include, []);
  assert.ok(!draft.rules.some((rule) => rule.type === 'required_status_checks'));
});

test('setup adds .gitattributes so kit scripts keep LF, and keeps the user lines', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.png binary\n');
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]).status, 0);
  const text = read(dir, '.gitattributes');
  assert.match(text, /\*\.png binary/);
  for (const line of ['*.sh text eol=lf', 'scripts/sdk text eol=lf', 'scripts/commands.env text eol=lf', '.githooks/* text eol=lf']) assert.ok(text.includes(line), line);
  run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]);
  assert.equal(read(dir, '.gitattributes'), text, 'second run changes nothing');
});

test('setup from a subfolder installs at the repo root', () => {
  const dir = repo();
  const sub = path.join(dir, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend'], sub);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Using the repo root/);
  assert.ok(fs.existsSync(path.join(dir, 'specs-driven/config.yaml')));
  assert.equal(fs.existsSync(path.join(sub, 'specs-driven')), false);
  // --dir . still installs where you are.
  const here = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', '.'], sub);
  assert.equal(here.status, 0, here.stderr);
  assert.ok(fs.existsSync(path.join(sub, 'specs-driven/config.yaml')));
});

test('a missing --dir is an error, not a new folder', () => {
  const missing = path.join(os.tmpdir(), `sdk-def-missing-${process.pid}`);
  const result = run(['setup', '--yes', '--dir', missing]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Directory not found/);
  assert.equal(fs.existsSync(missing), false);
});

test('config.yaml with merge conflict markers stops setup', () => {
  const dir = repo();
  run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]);
  const file = path.join(dir, 'specs-driven/config.yaml');
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, `<<<<<<< HEAD\n${text}=======\n${text}>>>>>>> other\n`);
  const result = run(['setup', '--yes', '--dir', dir]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unresolved merge conflict markers/);
});

test('an existing CI running ./gradlew test is found as an overlap', () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/workflows/build.yml'), 'on: push\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: ./gradlew test\n');
  const report = JSON.parse(run(['audit', '--json', '--tool', 'claude', '--platform', 'backend', '--dir', dir]).stdout);
  assert.ok(report.overlaps.some((entry) => entry.id === 'ci'));
});

test('sdk check names what an old kit ci.yml is missing', () => {
  const dir = repo();
  run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]);
  const file = path.join(dir, '.github/workflows/ci.yml');
  fs.writeFileSync(file, read(dir, '.github/workflows/ci.yml').replace('uses: ./.github/actions/gitleaks', 'uses: gitleaks/gitleaks-action@v2'));
  const out = run(['check', '--dir', dir]).stdout;
  assert.match(out, /MISS ci .*missing: .*\.\/\.github\/actions\/gitleaks/);
});

// The composite action's scan step, run against real git repos with a stub gitleaks.
function scanStep() {
  const lines = fs.readFileSync(path.join(root, 'templates/github/actions/gitleaks/action.yml'), 'utf8').split('\n');
  const start = lines.findIndex((line) => line.trim() === '- name: scan commits');
  const runAt = lines.findIndex((line, index) => index > start && line.trim() === 'run: |');
  const indent = lines[runAt + 1].length - lines[runAt + 1].trimStart().length;
  const body = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() && line.length - line.trimStart().length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n');
}

test('gitleaks action fails instead of passing when the base branch is not available', () => {
  const stubs = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-def-gl-'));
  fs.writeFileSync(path.join(stubs, 'gitleaks'), '#!/bin/sh\necho "no leaks found"\nexit 0\n', { mode: 0o755 });
  const script = path.join(stubs, 'scan.sh');
  fs.writeFileSync(script, scanStep());
  const scan = (cwd, base) => spawnSync('bash', [script], { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${stubs}:${process.env.PATH}`, BASE_REF: base, CONFIG: '', ARGS: '' } });
  const dir = repo();
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  const missing = scan(dir, 'main');
  assert.equal(missing.status, 1, 'no origin/main: must fail');
  assert.match(missing.stderr, /origin\/main is not available/);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.equal(scan(dir, 'main').status, 0);
  assert.equal(scan(dir, '').status, 0, 'no base-ref: whole history, no check needed');
});
