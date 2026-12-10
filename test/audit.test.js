import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');

const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-audit-bin-'));
for (const name of ['claude', 'codex', 'kiro', 'cursor', 'gh', 'jq', 'gitleaks', 'lefthook']) {
  fs.writeFileSync(path.join(stubDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

function sdk(dir, args, { code = 0 } = {}) {
  const result = spawnSync(process.execPath, [bin, ...args, '--dir', dir], {
    encoding: 'utf8',
    env: { ...process.env, SDK_SKIP_GH: '1', PATH: `${stubDir}:${process.env.PATH}` },
  });
  assert.equal(result.status, code, result.stderr + result.stdout);
  return result.stdout;
}

function project(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-audit-'));
  spawnSync('git', ['init', '-q', dir]);
  const all = { 'package.json': '{"name":"app","dependencies":{"react":"18.0.0"}}\n', 'package-lock.json': '{}\n', ...files };
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));

function audit(dir, extra = []) {
  return JSON.parse(sdk(dir, ['audit', '--json', '--tool', 'claude', '--platform', 'frontend', ...extra]));
}

const overlap = (report, id) => report.overlaps.find((entry) => entry.id === id);

test('audit groups kit files into present, missing, outdated, partial and conflicting', () => {
  const dir = project();
  const fresh = audit(dir);
  assert.ok(fresh.summary.missing > 30);
  assert.equal(fresh.summary.present, 0);
  assert.equal(fresh.summary.outdated, 0);

  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', '1,2,3,4,5,6,7,8']);
  const installed = audit(dir);
  assert.equal(installed.summary.missing, 0);
  assert.equal(installed.summary.conflicting, 0);
  assert.ok(installed.summary.present > 30);

  // Unedited kit file from an older kit: hash is in the manifest, content differs from the template.
  const rel = 'scripts/notify.sh';
  fs.writeFileSync(path.join(dir, rel), '#!/usr/bin/env bash\n# older kit\n');
  const manifest = JSON.parse(read(dir, 'specs-driven/manifest.json'));
  manifest.files[rel] = spawnSync('sha256sum', { input: '#!/usr/bin/env bash\n# older kit\n', encoding: 'utf8' }).stdout.split(' ')[0];
  fs.writeFileSync(path.join(dir, 'specs-driven/manifest.json'), JSON.stringify(manifest));
  // Edited kit file, and a file the kit never wrote at a kit path.
  fs.appendFileSync(path.join(dir, '.claude/skills/fix/SKILL.md'), '\nmy note\n');
  fs.writeFileSync(path.join(dir, 'scripts/worktree-new.sh'), '#!/bin/sh\necho mine\n');
  fs.unlinkSync(path.join(dir, 'REVIEW.md'));
  const report = audit(dir);
  const status = (p) => report.items.find((entry) => entry.path === p)?.status;
  assert.equal(status(rel), 'outdated');
  assert.equal(status('.claude/skills/fix/SKILL.md'), 'partial');
  assert.equal(status('scripts/worktree-new.sh'), 'conflicting');
  assert.equal(status('REVIEW.md'), 'missing');
  assert.equal(status('AGENTS.md'), 'present');

  // setup updates the outdated, unedited file in place and keeps the other two.
  const out = sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--verbose']);
  assert.match(out, /update scripts\/notify\.sh/);
  assert.doesNotMatch(read(dir, 'scripts/notify.sh'), /older kit/);
  assert.match(read(dir, '.claude/skills/fix/SKILL.md'), /my note/);
  assert.match(read(dir, 'scripts/worktree-new.sh'), /echo mine/);
});

test('CLAUDE.md versus AGENTS.md versus .cursorrules are found and the user text survives setup', () => {
  const dir = project({ 'CLAUDE.md': '# Mine\nUse tabs.\n', 'AGENTS.md': '# Agents\nRun make test.\n', '.cursorrules': 'always be brief\n' });
  const found = overlap(audit(dir), 'instructions');
  assert.deepEqual(found.existing.sort(), ['.cursorrules', 'AGENTS.md', 'CLAUDE.md']);
  assert.equal(found.needsDecision, true);
  assert.match(found.reason, /pointer/);
  const only = overlap(audit(project({ '.cursorrules': 'x\n' })), 'instructions');
  assert.equal(only.recommend, 'keep-both');
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.match(read(dir, 'CLAUDE.md'), /Use tabs/);
  assert.match(read(dir, 'AGENTS.md'), /Run make test/);
  assert.equal(read(dir, '.cursorrules'), 'always be brief\n');
  // Once the kit block is in the files they are no longer foreign.
  assert.deepEqual(overlap(audit(dir), 'instructions').existing, ['.cursorrules']);
});

test('an existing CI workflow is found, and keep-theirs makes setup and check use it', () => {
  const dir = project({ '.github/workflows/test.yml': 'name: tests\non: [push]\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n' });
  const found = overlap(audit(dir), 'ci');
  assert.deepEqual(found.existing, ['.github/workflows/test.yml']);
  assert.equal(found.recommend, 'keep-theirs');
  const withoutDecision = sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.match(withoutDecision, /1 file overlap to settle \(ci\): run \/sdk:init in your agent/);
  assert.equal(exists(dir, '.github/workflows/ci.yml'), false, 'pending counts as keep-theirs: no rival workflow');
  const pending = JSON.parse(read(dir, 'specs-driven/pending-decisions.json')).pending;
  assert.deepEqual(pending.map((entry) => entry.id), ['ci']);
  assert.deepEqual(pending[0].existing, ['.github/workflows/test.yml']);
  assert.equal(pending[0].recommend, 'keep-theirs');

  sdk(dir, ['decide', 'ci=keep-theirs']);
  assert.equal(exists(dir, 'specs-driven/pending-decisions.json'), false, 'decide clears the last pending entry');
  assert.equal(JSON.parse(read(dir, 'specs-driven/manifest.json')).canonical.ci.path, '.github/workflows/test.yml');
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.equal(exists(dir, '.github/workflows/ci.yml'), false);
  assert.equal(exists(dir, '.github/workflows/specs-driven-ci.yml'), false);
  assert.equal(read(dir, '.github/workflows/test.yml').includes('npm test'), true);
  const before = spawnSync(process.execPath, [bin, 'check', '--dir', dir], { encoding: 'utf8' }).stdout;
  assert.match(before, /MISS ci \.github\/workflows\/test\.yml/);
  fs.appendFileSync(path.join(dir, '.github/workflows/test.yml'), '      - run: bash scripts/ci-gates.sh test\n');
  const after = spawnSync(process.execPath, [bin, 'check', '--dir', dir], { encoding: 'utf8' }).stdout;
  assert.match(after, /PASS ci \.github\/workflows\/test\.yml/);
  // The audit shows the decision and no longer asks.
  const report = audit(dir);
  assert.equal(overlap(report, 'ci').decision, 'keep-theirs');
  assert.equal(report.undecided.includes('ci'), false);
});

test('husky versus .githooks is found, keep-theirs leaves core.hooksPath and the hooks alone', () => {
  const dir = project({ '.husky/pre-commit': 'npx lint-staged\n', '.github/pull_request_template.md': 'My PR template\n' });
  spawnSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: dir });
  const report = audit(dir);
  assert.deepEqual(overlap(report, 'hooks').existing, ['.husky/']);
  assert.match(overlap(report, 'hooks').reason, /core\.hooksPath/);
  assert.deepEqual(overlap(report, 'pr-template').existing, ['.github/pull_request_template.md']);
  sdk(dir, ['decide', 'hooks=keep-theirs', 'pr-template=keep-theirs']);
  const out = sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.match(out, /yours are canonical/);
  assert.equal(exists(dir, '.githooks/pre-commit'), false);
  assert.equal(exists(dir, '.github/PULL_REQUEST_TEMPLATE.md'), false);
  assert.equal(read(dir, '.husky/pre-commit'), 'npx lint-staged\n');
  assert.equal(spawnSync('git', ['config', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '.husky');
  const check = spawnSync(process.execPath, [bin, 'check', '--dir', dir], { encoding: 'utf8' }).stdout;
  assert.match(check, /MISS pre-commit \.husky\//);
  assert.match(check, /PASS pr-template \.github\/pull_request_template\.md/);
  fs.writeFileSync(path.join(dir, '.husky/pre-commit'), 'npx lint-staged\nbash scripts/pre-commit.sh\n');
  assert.match(spawnSync(process.execPath, [bin, 'check', '--dir', dir], { encoding: 'utf8' }).stdout, /PASS pre-commit \.husky\//);
});

test('replace overwrites the kit path after a backup and moves a differently named file aside', () => {
  const dir = project({ '.github/pull_request_template.md': 'My PR template\n', '.devcontainer/devcontainer.json': '{"image":"mine"}\n' });
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--devcontainer']);
  assert.equal(read(dir, '.devcontainer/devcontainer.json'), '{"image":"mine"}\n', 'without a decision setup keeps theirs');
  sdk(dir, ['decide', 'pr-template=replace', 'devcontainer=replace']);
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.ok(exists(dir, '.github/PULL_REQUEST_TEMPLATE.md'));
  assert.equal(read(dir, '.github/pull_request_template.md.sdk-backup'), 'My PR template\n');
  assert.equal(exists(dir, '.github/pull_request_template.md'), false);
  assert.equal(read(dir, '.devcontainer/devcontainer.json.sdk-backup'), '{"image":"mine"}\n');
  assert.match(read(dir, '.devcontainer/devcontainer.json'), /SDK_FIREWALL/);
});

test('contributor docs, dev container, code owners and lint config are listed; info items need no decision', () => {
  const dir = project({ 'CONTRIBUTING.md': '# Contribute\n', 'CODEOWNERS': '* @me\n', '.editorconfig': 'root = true\n', '.devcontainer.json': '{}\n' });
  const report = audit(dir, ['--devcontainer']);
  assert.equal(overlap(audit(dir), 'devcontainer'), undefined, 'devcontainer off: no overlap');
  assert.equal(overlap(report, 'playbook').needsDecision, false);
  assert.equal(overlap(report, 'style').needsDecision, false);
  assert.match(overlap(report, 'codeowners').reason, /before a root CODEOWNERS/);
  assert.deepEqual(overlap(report, 'devcontainer').existing, ['.devcontainer.json']);
  assert.equal(report.undecided.includes('playbook'), false);
  const markdown = sdk(dir, ['audit', '--tool', 'claude', '--platform', 'frontend']);
  assert.match(markdown, /## Files that do the same job/);
  assert.match(markdown, /bash scripts\/sdk decide /);
});

function ptySetup(dir) {
  const command = `${process.execPath} ${bin} setup --dir ${dir}`;
  return spawnSync('script', ['-qfec', command, '/dev/null'], {
    input: '\r\r\r\r',
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, SDK_SKIP_GH: '1', PATH: `${stubDir}:${process.env.PATH}` },
  });
}

test('interactive setup asks no overlap questions: it keeps theirs and hands the decisions to /sdk:init', () => {
  const dir = project({
    'AGENTS.md': '# Agents\n',
    '.cursorrules': 'x\n',
    '.github/pull_request_template.md': 'Mine\n',
    '.github/workflows/test.yml': 'on: [push]\njobs:\n  t:\n    runs-on: x\n    steps:\n      - run: npm test\n',
  });
  const result = ptySetup(dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout, /keep-theirs \/ replace|Overlap:/);
  assert.match(result.stdout, /3 file overlaps to settle \(instructions, pr-template, ci\): run \/sdk:init in your agent/);
  assert.equal(exists(dir, '.github/PULL_REQUEST_TEMPLATE.md'), false);
  assert.equal(exists(dir, '.github/workflows/ci.yml'), false);
  assert.equal(read(dir, '.github/pull_request_template.md'), 'Mine\n');
  const pending = JSON.parse(read(dir, 'specs-driven/pending-decisions.json')).pending;
  assert.deepEqual(pending.map((entry) => entry.id), ['instructions', 'pr-template', 'ci']);
  for (const entry of pending) {
    assert.deepEqual(entry.options.map((option) => option.choice), ['keep-theirs', 'replace', 'keep-both']);
    assert.match(entry.decide, new RegExp(`scripts/sdk decide ${entry.id}=`));
  }

  const check = spawnSync(process.execPath, [bin, 'check', '--dir', dir], { encoding: 'utf8' }).stdout;
  assert.match(check, /MISS decisions specs-driven\/pending-decisions\.json 3 file overlap\(s\) to settle .*run \/sdk:init/);
  assert.match(check, /PASS pr-template \.github\/pull_request_template\.md yours/);
  assert.match(sdk(dir, ['status']), /3 file overlap\(s\) to settle[\s\S]*\/sdk:init/);

  sdk(dir, ['decide', 'pr-template=keep-both']);
  assert.deepEqual(JSON.parse(read(dir, 'specs-driven/pending-decisions.json')).pending.map((entry) => entry.id), ['instructions', 'ci']);
  sdk(dir, ['decide', 'instructions=keep-both', 'ci=keep-theirs']);
  assert.equal(exists(dir, 'specs-driven/pending-decisions.json'), false);
  assert.match(spawnSync(process.execPath, [bin, 'check', '--dir', dir], { encoding: 'utf8' }).stdout, /PASS decisions/);
  assert.doesNotMatch(sdk(dir, ['status']), /overlap/);
  // A later setup run does not bring the decided overlaps back.
  const again = sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.doesNotMatch(again, /overlap/);
  assert.ok(exists(dir, '.github/PULL_REQUEST_TEMPLATE.md'), 'keep-both adds the kit template next to yours');
});

test('--decide settles overlaps at setup time, only when asked', () => {
  const dir = project({ '.husky/pre-commit': 'npx lint-staged\n', '.github/workflows/test.yml': 'on: [push]\njobs:\n  t:\n    steps:\n      - run: npm test\n' });
  spawnSync('git', ['config', 'core.hooksPath', '.husky'], { cwd: dir });
  const out = sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--decide', 'ci=keep-theirs']);
  assert.equal(JSON.parse(read(dir, 'specs-driven/manifest.json')).canonical.ci.choice, 'keep-theirs');
  assert.match(out, /1 file overlap to settle \(hooks\)/);
  assert.match(out, /hooks decision pending/);
  assert.equal(spawnSync('git', ['config', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '.husky');
  assert.equal(exists(dir, '.githooks/pre-commit'), false);
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--decide', 'hooks=maybe'], { code: 2 });
});

test('a dry run writes no pending file', () => {
  const dir = project({ '.github/workflows/test.yml': 'on: [push]\njobs:\n  t:\n    steps:\n      - run: npm test\n' });
  sdk(dir, ['setup', '--yes', '--dry-run', '--tool', 'claude', '--platform', 'frontend']);
  assert.equal(exists(dir, 'specs-driven/pending-decisions.json'), false);
});

test('decide rejects unknown ids and choices', () => {
  const dir = project();
  sdk(dir, ['decide', 'ci=keep-theirs'], { code: 1 });
  const dir2 = project({ '.husky/pre-commit': 'x\n' });
  sdk(dir2, ['decide', 'hooks=maybe'], { code: 1 });
});

test('audit is read-only', () => {
  const dir = project({ 'CLAUDE.md': '# Mine\n' });
  const before = fs.readdirSync(dir).sort();
  audit(dir);
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
  assert.equal(read(dir, 'CLAUDE.md'), '# Mine\n');
});
