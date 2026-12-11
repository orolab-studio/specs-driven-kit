import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeCanonical } from '../src/canonical-merge.js';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
const fakeTools = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-canonical-bin-'));
fs.writeFileSync(path.join(fakeTools, 'lefthook'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
after(() => fs.rmSync(fakeTools, { recursive: true, force: true }));
const rootDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-canonical-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q');
  return dir;
};
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
function write(dir, rel, content, mode) {
  const dest = path.join(dir, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content, { mode });
}
function git(dir, ...args) {
  const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
function sdk(dir, args, status = 0, env = { ...process.env, PATH: `${fakeTools}${path.delimiter}${process.env.PATH}` }) {
  const result = spawnSync(process.execPath, [bin, ...args, '--dir', dir], { encoding: 'utf8', env: { ...env, SDK_SKIP_GH: '1' } });
  if (status !== null) assert.equal(result.status, status, result.stderr + result.stdout);
  return result.stdout;
}
const setup = (dir, ...args) => sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--owner', 'rolab-test', '--json', ...args]);
const audit = (dir) => JSON.parse(sdk(dir, ['audit', '--json', '--tool', 'claude', '--platform', 'frontend']));

test('PR overlap follows case-insensitive Git matching without duplicating spelling variants', (t) => {
  const dir = rootDir(t);
  const pr = '.github/Pull_Request_Template.md';
  write(dir, pr, '# Original\r\n');
  git(dir, 'config', 'core.ignoreCase', 'true');
  git(dir, 'add', pr);
  const index = git(dir, 'ls-files', '--stage');
  const original = read(dir, pr);
  assert.deepEqual(audit(dir).overlaps.find((entry) => entry.id === 'pr-template').existing, [pr]);
  setup(dir, '--decide', 'pr-template=keep-theirs');
  assert.equal(mergeCanonical(dir, { dryRun: true }).find((entry) => entry.path === pr).action, 'would-merge');
  assert.equal(read(dir, pr), original);
  mergeCanonical(dir);
  assert.equal(git(dir, 'ls-files', '--stage'), index);
  assert.ok(read(dir, pr).startsWith(original));
  assert.match(read(dir, pr), /Specs-Driven Checklist\r\n/);
  assert.doesNotMatch(read(dir, pr), /(?<!\r)\n/);
  const first = read(dir, pr);
  mergeCanonical(dir);
  assert.equal(read(dir, pr), first);
  assert.equal(exists(dir, '.github/PULL_REQUEST_TEMPLATE/specs-driven.md'), false);
});

const review = `name: Review
on: pull_request
jobs:
  reviewer:
    runs-on: ubuntu-latest
    steps:
      - name: Existing reviewer
        uses: anthropics/claude-code-action@v1
        with:
          prompt: |
            Review PR changes.
          claude_args: --max-turns 5
`;

test('Claude review workflow is an overlap and keep-theirs updates its prompt without duplicating action', (t) => {
  const dir = rootDir(t);
  const existing = '.github/workflows/review-pr.yml';
  write(dir, existing, review);
  const installed = JSON.parse(setup(dir));
  assert.ok(installed.pending.includes('agent-review'));
  assert.equal(exists(dir, '.github/workflows/agent-review.yml'), false);
  assert.equal(read(dir, existing), review);
  sdk(dir, ['decide', 'agent-review=keep-theirs']);
  mergeCanonical(dir);
  assert.match(read(dir, existing), /Review PR changes\.\n {12}Read REVIEW.md/);
  assert.match(read(dir, existing), /claude_args: --max-turns 5/);
  assert.match(sdk(dir, ['check'], null), /PASS agent-review \.github\/workflows\/review-pr.yml/);
  assert.equal(mergeCanonical(dir).filter((entry) => entry.path === existing).length, 0);
});

test('older kit-owned duplicate reviewer is removed but a modified duplicate is kept for owner review', (t) => {
  const dir = rootDir(t);
  setup(dir);
  const duplicate = '.github/workflows/agent-review.yml';
  const content = read(dir, duplicate);
  const existing = '.github/workflows/review-pr.yml';
  write(dir, existing, review);
  sdk(dir, ['decide', 'agent-review=keep-theirs']);
  write(dir, duplicate, content + '\n# local customisation\n');
  assert.equal(mergeCanonical(dir).find((entry) => entry.path === duplicate).action, 'skip');
  assert.match(read(dir, duplicate), /local customisation/);
  write(dir, duplicate, content);
  assert.equal(mergeCanonical(dir).find((entry) => entry.path === duplicate).action, 'prune');
  assert.equal(exists(dir, duplicate), false);
});

test('native active hooks remain canonical without Lefthook, get both kit gates, and preserve modes', (t) => {
  const dir = rootDir(t);
  const native = '.githooks/pre-commit';
  write(dir, native, '#!/bin/sh\nexec printf "existing hook\\n"\n', 0o711);
  git(dir, 'config', 'core.hooksPath', '.githooks');
  const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-no-lefthook-'));
  t.after(() => fs.rmSync(shim, { recursive: true, force: true }));
  fs.symlinkSync(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim(), path.join(shim, 'git'));
  const env = { ...process.env, PATH: shim };
  const result = JSON.parse(sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--json'], 0, env));
  assert.ok(result.pending.includes('hooks'));
  assert.equal(exists(dir, 'lefthook.yml'), false);
  assert.equal(exists(dir, '.githooks/pre-push'), false);
  sdk(dir, ['decide', 'hooks=keep-theirs'], 0, env);
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = shim;
    mergeCanonical(dir);
  } finally {
    process.env.PATH = originalPath;
  }
  assert.match(read(dir, native), /bash scripts\/pre-commit.sh \|\| exit \$\?\nexec printf/);
  assert.match(read(dir, '.githooks/pre-push'), /bash scripts\/ci-gates.sh test/);
  assert.equal(fs.statSync(path.join(dir, native)).mode & 0o777, 0o711);
  assert.equal(git(dir, 'config', 'core.hooksPath').trim(), '.githooks');
  assert.match(sdk(dir, ['check'], null, env), /PASS pre-commit \.githooks\//);
});

const ci = (runner = 'ubuntu-latest', trigger = 'pull_request') => `name: My CI
on: ${trigger}
jobs:
  verify:
    runs-on: ${runner}
    steps:
      - name: Checkout
        uses: actions/checkout@v4
        with:
          fetch-depth: 1 # checkout depth set here
      - name: Existing test
        run: npm test
`;

for (const [runner, expectSemgrep] of [['ubuntu-latest', true], ['[self-hosted, linux]', false]]) {
  test(`keep-theirs wires CI on ${runner} and preserves the old test and CODEOWNERS`, (t) => {
    const dir = rootDir(t);
    const workflow = '.github/workflows/my-ci.yml';
    const owners = '# Existing ownership\n* @team/original\n/src/ @team/app\n';
    write(dir, workflow, ci(runner));
    write(dir, 'CODEOWNERS', owners);
    setup(dir, '--decide', 'ci=keep-theirs,codeowners=keep-theirs');
    const merged = mergeCanonical(dir);
    if (!expectSemgrep) assert.match(merged.find((entry) => entry.path === workflow).note, /Skipped adding Semgrep/);
    const current = read(dir, workflow);
    assert.match(current, /fetch-depth: 0 # checkout depth set here/);
    assert.match(current, /uses: \.\/\.github\/actions\/gitleaks/);
    assert.match(current, /run: bash scripts\/ci-gates.sh test/);
    assert.match(current, /run: npm test/);
    assert.equal(current.includes('semgrep ci --config p/default'), expectSemgrep);
    assert.ok(read(dir, 'CODEOWNERS').endsWith(owners));
    assert.match(read(dir, 'CODEOWNERS'), /^\/specs-driven\/config.yaml @rolab-test$/m);
    assert.equal(exists(dir, '.github/workflows/ci.yml'), false);
    assert.equal(exists(dir, '.github/CODEOWNERS'), false);
    mergeCanonical(dir);
    assert.equal(read(dir, workflow), current);
  });
}

test('elevated CI triggers and symlink ancestors are left untouched', (t) => {
  const dir = rootDir(t);
  const workflow = '.github/workflows/mine.yml';
  write(dir, workflow, ci('ubuntu-latest', 'pull_request_target'));
  write(dir, '.github/pull_request_template.md', '# Original\n');
  setup(dir, '--decide', 'ci=keep-theirs,pr-template=keep-theirs');
  const outside = rootDir(t);
  const original = '# Outside\n';
  write(outside, 'pull_request_template.md', original);
  fs.renameSync(path.join(dir, '.github'), path.join(dir, '.github-old'));
  fs.symlinkSync(outside, path.join(dir, '.github'));
  mergeCanonical(dir);
  assert.equal(read(outside, 'pull_request_template.md'), original);
  fs.unlinkSync(path.join(dir, '.github'));
  fs.renameSync(path.join(dir, '.github-old'), path.join(dir, '.github'));
  assert.equal(mergeCanonical(dir).find((entry) => entry.path === workflow).action, 'skip');
  assert.equal(read(dir, workflow), ci('ubuntu-latest', 'pull_request_target'));
});

test('multiple checkout jobs: the sole pnpm filter test job gets the gates', (t) => {
  const dir = rootDir(t);
  const checkout = '      - uses: actions/checkout@v4\n';
  const ciFile = '.github/workflows/monorepo.yml';
  const lint = '  lint:\n    runs-on: ubuntu-latest\n    steps:\n' + checkout + '      - run: echo lint\n';
  const tests = '  test:\n    runs-on: ubuntu-latest\n    steps:\n' + checkout + '      - run: pnpm --filter "@project/base" test\n';
  write(dir, ciFile, 'name: monorepo\non: pull_request\njobs:\n' + lint + tests);
  assert.ok(audit(dir).overlaps.find((entry) => entry.id === 'ci').existing.includes(ciFile));
  setup(dir, '--decide', 'ci=keep-theirs');
  mergeCanonical(dir);
  const current = read(dir, ciFile);
  assert.ok(current.includes(lint + '  test:'));
  assert.match(current, /  test:[\s\S]*fetch-depth: 0[\s\S]*pnpm --filter "@project\/base" test[\s\S]*bash scripts\/ci-gates\.sh test/);
});
