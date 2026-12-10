import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { labelsFor } from '../src/cli.js';
import { parseConfig, writeConfig } from '../src/config.js';
import { runDoctor } from '../src/doctor.js';
import { ALL_LEVELS, DEFAULT_LEVELS, LEVELS, closeLevels, dropLevels, fileActive, formatLevels, levelsOf, parseLevels } from '../src/levels.js';
import { pendingOverlaps } from '../src/overlaps.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const env = { ...process.env, SDK_SKIP_GH: '1' };

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-levels-'));
}

function run(args) {
  return spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env });
}

function has(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

function read(dir, rel) {
  return fs.readFileSync(path.join(dir, rel), 'utf8');
}

const L8_ONLY = ['.github/workflows/agent-review.yml', '.github/workflows/agent-ready.yml', 'scripts/review-cap.sh', 'specs-driven/agent-prompt.md'];
const L4_ONLY = ['scripts/worktree-new.sh', 'scripts/worktree-prune.sh', '.claude/skills/parallel-batch/SKILL.md'];
const L3_ONLY = ['.claude/settings.json', 'scripts/notify.sh', '.github/workflows/ci.yml', '.github/actions/gitleaks/action.yml', 'specs-driven/ruleset.json'];
const L2_ONLY = ['scripts/pre-commit.sh', '.githooks/pre-commit', '.githooks/pre-push', 'lefthook.yml'];
const SHARED = ['scripts/guard.sh', 'scripts/ci-gates.sh', '.gitleaks.toml'];
const L1 = ['AGENTS.md', 'CLAUDE.md', 'specs-driven/config.yaml', 'specs-driven/PLAYBOOK.md', 'specs-driven/feature-map.md', '.claude/commands/sdk.md', '.claude/skills/fix/SKILL.md', '.claude/skills/test-writer/SKILL.md', '.github/PULL_REQUEST_TEMPLATE.md', '.github/CODEOWNERS', 'scripts/sdk', 'scripts/commands.env'];
const ALL = '1,2,3,4,5,6,7,8';

test('levels: parsing, dependencies, legacy installs count as all eight', () => {
  assert.deepEqual(LEVELS.map((entry) => entry.level), ALL_LEVELS);
  assert.deepEqual(DEFAULT_LEVELS, [1, 2, 3, 4, 5]);
  assert.deepEqual(parseLevels('5,1,L3,3'), [1, 3, 5]);
  assert.deepEqual(parseLevels('[1, 2]'), [1, 2]);
  for (const bad of ['0', '9', 'x', '', '1,,x', undefined]) assert.equal(parseLevels(bad), null, String(bad));
  assert.equal(levelsOf(null), null, 'no install');
  assert.deepEqual(levelsOf({ tool: 'claude' }), ALL_LEVELS, 'config without levels predates levels');
  assert.deepEqual(levelsOf({ levels: [1, 3] }), [1, 3]);
  assert.deepEqual(levelsOf({ levels: [1, 42] }), ALL_LEVELS);
  assert.deepEqual(closeLevels([2, 5, 8]), { levels: [1, 2, 3, 5, 8], notes: ['L1 is required: added', 'L3 Guard added: L5, L8 need it'] });
  assert.deepEqual(closeLevels([1, 2, 4]).notes, []);
  assert.deepEqual(dropLevels([1, 2, 3, 5, 8], [3]), { levels: [1, 2], extra: [5, 8] });
  assert.deepEqual(dropLevels([1, 2, 3, 4], [4]), { levels: [1, 2, 3], extra: [] });
  assert.equal(fileActive('.github/workflows/agent-review.yml', [1, 2, 3]), false);
  assert.equal(fileActive('.github/workflows/agent-review.yml', [1, 8]), true);
  assert.equal(fileActive('scripts/guard.sh', [1, 2]), true, 'shared by L2 and L3');
  assert.equal(fileActive('scripts/guard.sh', [1, 4]), false);
  assert.equal(fileActive('AGENTS.md', [1]), true);
  assert.deepEqual(parseConfig(writeConfig({ tool: 'claude', levels: [1, 3, 5], areas: [] })).levels, [1, 3, 5]);
  assert.match(writeConfig({ tool: 'claude', levels: [1, 3, 5], areas: [] }), /^levels: \[1, 3, 5\]$/m);
  assert.doesNotMatch(writeConfig({ tool: 'claude', areas: [] }), /^levels:/m);
  const listing = formatLevels([1, 2, 3, 5, 8]);
  assert.match(listing, /^levels on: L1 L2 L3 L5 L8/);
  assert.match(listing, /\[on\]  L5 Tests \(TDD\) \(needs L3\)/);
  assert.match(listing, /\[off\] L4 Worktrees/);
  assert.match(formatLevels(null), /setup default: L1-L5/);
});

test('a new install defaults to L1-L5: git hooks, guard, CI, worktrees, TDD; no mutation, notify, or agent CI', () => {
  const dir = tmp();
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Levels: L1 L2 L3 L4 L5\. Change/);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^levels: \[1, 2, 3, 4, 5\]$/m);
  for (const rel of [...L1, ...L2_ONLY, ...SHARED, ...L3_ONLY, ...L4_ONLY]) assert.ok(has(dir, rel), rel);
  for (const rel of L8_ONLY) assert.equal(has(dir, rel), false, rel);
  const check = run(['check', '--dir', dir]).stdout;
  assert.match(check, /PASS agent-review .*n\/a \(L8 is off/);
  assert.match(check, /PASS mutation .*n\/a \(L6 is off/);
  assert.match(check, /PASS ci \.github\/workflows\/ci\.yml/);
  assert.match(read(dir, '.claude/commands/sdk/code.md'), /Without L5: write the test with the code/);
  assert.equal(run(['setup', '--yes', '--dir', dir]).stdout.includes('removed'), false, 'a re-run keeps the saved selection');
});

test('--levels 1 installs the spec flow only: no guard, git hooks, CI, or tool hooks', () => {
  const dir = tmp();
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', '1', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Git hooks: none \(L2 is off/);
  assert.equal(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '');
  for (const rel of L1) assert.ok(has(dir, rel), rel);
  for (const rel of [...L2_ONLY, ...SHARED, ...L3_ONLY, ...L4_ONLY, ...L8_ONLY]) assert.equal(has(dir, rel), false, rel);
  const check = run(['check', '--dir', dir]).stdout;
  assert.match(check, /PASS guard .*n\/a \(L2 is off/);
  assert.match(check, /PASS hooks .*n\/a \(L3 is off/);
  assert.equal(run(['setup', '--yes', '--levels', '9', '--dir', dir]).status, 2);
  assert.equal(run(['setup', '--yes', '--levels', 'x', '--dir', dir]).status, 2);
});

test('levels are independent where the code allows: L2 alone, L3 alone, L4 alone, L8 pulls in L3', () => {
  const only = (levels) => {
    const dir = tmp();
    const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', levels, '--dir', dir]);
    assert.equal(result.status, 0, result.stderr);
    return { dir, result };
  };
  const l2 = only('2').dir;
  for (const rel of [...L2_ONLY, ...SHARED]) assert.ok(has(l2, rel), `L2 ${rel}`);
  for (const rel of [...L3_ONLY, ...L4_ONLY, ...L8_ONLY]) assert.equal(has(l2, rel), false, `L2 ${rel}`);
  const l3 = only('1,3').dir;
  for (const rel of [...SHARED, ...L3_ONLY]) assert.ok(has(l3, rel), `L3 ${rel}`);
  for (const rel of [...L2_ONLY, ...L4_ONLY, ...L8_ONLY]) assert.equal(has(l3, rel), false, `L3 ${rel}`);
  const l4 = only('4').dir;
  for (const rel of L4_ONLY) assert.ok(has(l4, rel), `L4 ${rel}`);
  for (const rel of [...L2_ONLY, ...SHARED, ...L3_ONLY, ...L8_ONLY]) assert.equal(has(l4, rel), false, `L4 ${rel}`);
  const l8 = only('1,8');
  assert.match(l8.result.stdout, /Levels: L1 L3 L8\. L3 Guard added: L8 needs it/);
  assert.match(read(l8.dir, 'specs-driven/config.yaml'), /^levels: \[1, 3, 8\]$/m);
  for (const rel of [...L8_ONLY, ...SHARED, ...L3_ONLY]) assert.ok(has(l8.dir, rel), `L8 ${rel}`);
  assert.equal(has(l8.dir, 'scripts/worktree-new.sh'), false);
  const mixed = only('1,2,3,5,8');
  assert.match(mixed.result.stdout, /Levels: L1 L2 L3 L5 L8\. Change/);
  assert.equal(has(mixed.dir, 'scripts/worktree-new.sh'), false, 'L4 off');
  assert.ok(has(mixed.dir, '.githooks/pre-push') && has(mixed.dir, '.github/workflows/agent-ready.yml'));
  assert.match(only('3,5').result.stdout, /L1 is required: added/);
});

test('an install without levels keeps everything (all eight) and nothing is pruned', () => {
  const dir = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', ALL, '--dir', dir]).status, 0);
  // What a 0.7.0 install looks like: no levels line in config.yaml.
  const file = path.join(dir, 'specs-driven/config.yaml');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^# Adoption levels.*\nlevels: .*\n/m, ''));
  assert.doesNotMatch(read(dir, 'specs-driven/config.yaml'), /^levels:/m);
  assert.match(run(['level', '--dir', dir]).stdout, /^levels on: L1 L2 L3 L4 L5 L6 L7 L8/);
  const again = run(['setup', '--yes', '--dir', dir]);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /removed/);
  assert.match(again.stdout, /Levels: L1 L2 L3 L4 L5 L6 L7 L8/);
  for (const rel of [...L1, ...L2_ONLY, ...SHARED, ...L3_ONLY, ...L4_ONLY, ...L8_ONLY]) assert.ok(has(dir, rel), rel);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^levels: \[1, 2, 3, 4, 5, 6, 7, 8\]$/m);
});

test('sdk level shows on/off; add, remove and set change it; removing prunes unedited files and keeps edited ones', () => {
  const dir = tmp();
  assert.match(run(['level', '--dir', dir]).stdout, /no install yet/);
  assert.equal(run(['level', 'add', '2', '--dir', dir]).status, 2, 'no install yet');
  assert.equal(run(['setup', '--yes', '--tool', 'claude,cursor', '--platform', 'frontend', '--levels', ALL, '--dir', dir]).status, 0);
  const listing = run(['level', '--dir', dir]);
  assert.equal(listing.status, 0);
  assert.match(listing.stdout, /^levels on: L1 L2 L3 L4 L5 L6 L7 L8/);
  for (const entry of LEVELS) assert.match(listing.stdout, new RegExp(`\\[on\\] {1,2}L${entry.level} ${entry.name.replace(/[()]/g, '\\$&')}`));
  const json = JSON.parse(run(['level', '--json', '--dir', dir]).stdout);
  assert.deepEqual(json.on, ALL_LEVELS);
  assert.equal(json.levels.length, 8);

  fs.appendFileSync(path.join(dir, 'scripts/worktree-new.sh'), '# my change\n');
  const removed = run(['level', 'remove', '4,8', '--dir', dir]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(removed.stdout, /removed, 1 kept \(edited, not selected\)/);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^levels: \[1, 2, 3, 5, 6, 7\]$/m);
  for (const rel of [...L8_ONLY, 'scripts/worktree-prune.sh', '.claude/skills/parallel-batch/SKILL.md']) assert.equal(has(dir, rel), false, rel);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/skills/parallel-batch')), false, 'skill link pruned');
  assert.ok(has(dir, 'scripts/worktree-new.sh'), 'edited file kept');
  for (const rel of [...L1, ...L2_ONLY, ...SHARED, ...L3_ONLY]) assert.ok(has(dir, rel), rel);
  assert.match(read(dir, 'specs-driven/config.yaml'), /tools:\n {2}- claude\n {2}- cursor/, 'the rest of the selection is kept');

  // L3 goes, and the levels that need it go with it.
  const dropped = run(['level', 'remove', '3', '--dir', dir]);
  assert.equal(dropped.status, 0, dropped.stderr);
  assert.match(dropped.stdout, /L5, L6, L7 also removed: they need L3/);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^levels: \[1, 2\]$/m);
  for (const rel of [...L3_ONLY, '.cursor/hooks.json']) assert.equal(has(dir, rel), false, rel);
  for (const rel of [...L2_ONLY, ...SHARED]) assert.ok(has(dir, rel), rel);

  const added = run(['level', 'add', '6', '--dir', dir]);
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /Levels: L1 L2 L3 L6\. L3 Guard added: L6 needs it/);
  assert.ok(has(dir, '.claude/settings.json'));
  assert.equal(run(['level', 'set', '1,4', '--dir', dir]).status, 0);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^levels: \[1, 4\]$/m);
  assert.equal(has(dir, 'scripts/guard.sh'), false);
  assert.match(run(['level', 'remove', '1', '--dir', dir]).stderr, /L1 is the core/);
  assert.equal(run(['level', 'add', '9', '--dir', dir]).status, 2);
  assert.equal(run(['level', 'add', '--dir', dir]).status, 2);
  assert.equal(run(['level', 'bogus', '1', '--dir', dir]).status, 2);
});

test('overlaps of a level that is off are not raised', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/workflows/test.yml'), 'on: [push]\njobs:\n  t:\n    steps:\n      - run: npm test\n');
  fs.mkdirSync(path.join(dir, '.husky'));
  assert.deepEqual(pendingOverlaps(dir, [], [1]).map((entry) => entry.id), []);
  assert.deepEqual(pendingOverlaps(dir, [], [1, 2]).map((entry) => entry.id), ['hooks']);
  assert.deepEqual(pendingOverlaps(dir, [], [1, 3]).map((entry) => entry.id), ['ci']);
  assert.deepEqual(pendingOverlaps(dir, [], ALL_LEVELS).map((entry) => entry.id), ['ci', 'hooks']);
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', '1', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /overlap/);
});

test('labels follow the levels', () => {
  const names = (levels) => labelsFor('claude', levels).map(([name]) => name);
  assert.deepEqual(names([1, 3]), ['plan-approved', 'hotfix']);
  assert.deepEqual(names([1, 3, 5]), ['plan-approved', 'tests-approved', 'hotfix']);
  assert.deepEqual(names([1, 3, 6, 8]), ['plan-approved', 'hotfix', 'lint-config-approved', 'agent-ready', 'claude-review']);
  assert.deepEqual(names(ALL_LEVELS).length, 6);
});

test('doctor skips gitleaks and lefthook when L2 is off', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'specs-driven'));
  const asked = [];
  const which = (bin) => {
    asked.push(bin);
    return true;
  };
  const sink = { write() {} };
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'tool: claude\nlevels: [1, 3]\n');
  assert.equal(await runDoctor({ tool: 'claude', stdout: sink, stderr: sink, which, authStatus: () => true, dir }), 0);
  assert.equal(asked.includes('gitleaks'), false);
  assert.equal(asked.includes('lefthook'), false);
  asked.length = 0;
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'tool: claude\nlevels: [1, 2]\n');
  await runDoctor({ tool: 'claude', stdout: sink, stderr: sink, which, authStatus: () => true, dir });
  assert.ok(asked.includes('gitleaks') && asked.includes('lefthook'));
  asked.length = 0;
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'tool: claude\n');
  await runDoctor({ tool: 'claude', stdout: sink, stderr: sink, which, authStatus: () => true, dir });
  assert.ok(asked.includes('gitleaks') && asked.includes('lefthook'), 'no levels: all on');
});

function repo(levels) {
  const dir = tmp();
  const git = (...args) => spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.join(dir, 'specs-driven'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (const name of ['guard.sh', 'ci-gates.sh', 'notify.sh']) fs.copyFileSync(path.join(root, 'templates/scripts', name), path.join(dir, 'scripts', name));
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), `owner: "shinz"\n${levels ? `levels: [${levels}]\n` : ''}`);
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("old")\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}

const gateEnv = { ...process.env, GH_TOKEN: '', PR_NUMBER: '', GITHUB_REPOSITORY: '', BASE_REF: '', PR_LABELS: '', LABEL_ACTORS: '', MUTATION_CMD: '', SLACK_WEBHOOK_URL: '' };

function gate(dir, part, extra = {}) {
  return spawnSync('bash', ['scripts/ci-gates.sh', part], { cwd: dir, encoding: 'utf8', env: { ...gateEnv, ...extra } });
}

test('ci-gates.sh: test freeze and AC trace with L5, mutation and lint-config with L6, feature-map drift with L8', () => {
  for (const levels of ['1,3', '1,3,5', '1,3,6', '1,3,8', '1,3,5,6,8', null]) {
    const on = (level) => (levels ? levels.split(',').includes(String(level)) : true);
    const { dir, git } = repo(levels);
    const before = git('rev-parse', 'HEAD').stdout.trim();
    fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("changed")\n');
    fs.writeFileSync(path.join(dir, 'eslint.config.js'), 'export default [];\n');
    git('add', '.');
    git('commit', '-q', '-m', 'edit');
    const label = `levels ${levels}`;
    const diff = gate(dir, 'diff', { BEFORE_SHA: before });
    if (on(5)) {
      assert.equal(diff.status, 1, label);
      assert.match(diff.stderr, /edited existing test/);
    } else {
      assert.equal(diff.status, on(6) ? 1 : 0, `${label}: ${diff.stderr}`);
      assert.doesNotMatch(diff.stderr, /edited existing test/);
    }
    fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("old")\n');
    git('add', '.');
    git('commit', '-q', '-m', 'revert test');
    const lint = gate(dir, 'diff', { BEFORE_SHA: before });
    assert.equal(lint.status, on(6) ? 1 : 0, `${label} lint: ${lint.stderr}`);
    const trace = gate(dir, 'trace');
    assert.equal(trace.status, 0, trace.stderr);
    if (!on(5) && !on(8)) assert.match(trace.stdout, /skip trace \(L5 and L8 are off\)/);
    const mutation = gate(dir, 'mutation', { MUTATION_CMD: 'exit 1' });
    if (on(6)) assert.equal(mutation.status, 1, `${label} runs MUTATION_CMD`);
    else {
      assert.equal(mutation.status, 0, mutation.stderr);
      assert.match(mutation.stdout, /skip mutation \(L6 is off\)/);
    }
    fs.mkdirSync(path.join(dir, 'specs-driven/specs/health'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'specs-driven/changes'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs-driven/specs/health/spec.md'), '### REQ-health-001\n');
    fs.writeFileSync(path.join(dir, 'specs-driven/feature-map.md'), '# map\n');
    const drift = gate(dir, 'trace');
    assert.equal(drift.status, on(8) ? 1 : 0, `${label} drift: ${drift.stderr}`);
  }
});

test('guard.sh: existing tests and the tests phase are frozen only with L5', () => {
  for (const [levels, frozen] of [['1,3', false], ['1,3,4,6', false], ['1,3,5', true], [null, true]]) {
    const { dir } = repo(levels);
    const edit = spawnSync('bash', ['scripts/guard.sh', 'edit', 'tests/old.test.js'], { cwd: dir, encoding: 'utf8', env: gateEnv });
    if (frozen) assert.match(edit.stderr, /test edit/, String(levels));
    else assert.doesNotMatch(edit.stderr, /test edit/, String(levels));
    const sed = spawnSync('bash', ['scripts/guard.sh', 'bash', 'sed -i s/a/b/ tests/old.test.js'], { cwd: dir, encoding: 'utf8', env: gateEnv });
    if (frozen) assert.match(sed.stderr, /test edit/, String(levels));
    else assert.doesNotMatch(sed.stderr, /test edit/, String(levels));
    const phase = spawnSync('bash', ['scripts/guard.sh', 'edit', 'specs-driven/changes/x/proposal.md'], { cwd: dir, encoding: 'utf8', env: { ...gateEnv, SDK_PHASE: 'tests' } });
    assert.equal(phase.status, 0, phase.stderr);
    const source = spawnSync('bash', ['scripts/guard.sh', 'edit', 'src/app.js'], { cwd: dir, encoding: 'utf8', env: { ...gateEnv, SDK_PHASE: 'tests' } });
    if (frozen) assert.match(source.stderr, /tests-approved required/, String(levels));
    else assert.doesNotMatch(source.stderr, /tests-approved required/, String(levels));
  }
});

test('notify.sh is silent unless L7 is on (a missing levels key counts as on)', () => {
  for (const levels of ['1,3,5,6,8', '1,3,7', '1,3,5,7,8', null]) {
    const { dir } = repo(levels);
    const out = spawnSync('bash', ['scripts/notify.sh', 'hi'], { cwd: dir, encoding: 'utf8', env: gateEnv });
    assert.equal(out.status, 0, out.stderr);
    if (!levels || levels.split(',').includes('7')) assert.match(out.stdout, /SLACK_WEBHOOK_URL is empty/, String(levels));
    else assert.equal(out.stdout, '', String(levels));
  }
});

test('validate --trace needs AC ids in tests only with L5', () => {
  const plan = (dir) => {
    assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
    const delta = path.join(dir, 'specs-driven/changes/add-health/specs/health/spec.md');
    fs.writeFileSync(delta, '## ADDED\n\n### REQ-health-001 Health\n\nWhen a client calls /health, the API shall return 200.\n\n- AC-add-health-001: GET /health returns 200.\n\nRisk: low\n');
  };
  const low = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'backend', '--levels', '1,3,4', '--dir', low]).status, 0);
  plan(low);
  assert.doesNotMatch(run(['validate', 'add-health', '--trace', '--dir', low]).stdout, /trace: AC-add-health-001/);
  const high = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'backend', '--levels', '1,3,5', '--dir', high]).status, 0);
  plan(high);
  assert.match(run(['validate', 'add-health', '--trace', '--dir', high]).stdout, /trace: AC-add-health-001/);
});
