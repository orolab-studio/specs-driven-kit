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
import { DEFAULT_LEVEL, LEVELS, fileLevel, formatLevels, levelOf, parseLevel } from '../src/levels.js';
import { pendingOverlaps } from '../src/overlaps.js';
import { initialSingle, reduceSingle, renderSingle } from '../src/select.js';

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
const L2_ONLY = ['scripts/guard.sh', 'scripts/pre-commit.sh', 'scripts/ci-gates.sh', '.githooks/pre-commit', '.githooks/pre-push', 'lefthook.yml', '.gitleaks.toml'];
const L1 = ['AGENTS.md', 'CLAUDE.md', 'specs-driven/config.yaml', 'specs-driven/PLAYBOOK.md', 'specs-driven/feature-map.md', '.claude/commands/sdk.md', '.claude/skills/fix/SKILL.md', '.claude/skills/test-writer/SKILL.md', '.github/PULL_REQUEST_TEMPLATE.md', '.github/CODEOWNERS', 'scripts/sdk', 'scripts/commands.env'];

test('levels: eight cumulative levels, parsing, legacy installs count as L8', () => {
  assert.deepEqual(LEVELS.map((entry) => entry.level), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(DEFAULT_LEVEL, 3);
  assert.equal(parseLevel('3'), 3);
  assert.equal(parseLevel('L6'), 6);
  assert.equal(parseLevel(8), 8);
  for (const bad of ['0', '9', 'x', '', '2.5', undefined]) assert.equal(parseLevel(bad), null, String(bad));
  assert.equal(levelOf(null), null, 'no install');
  assert.equal(levelOf({ tool: 'claude' }), 8, 'config without level predates levels');
  assert.equal(levelOf({ level: 2 }), 2);
  assert.equal(levelOf({ level: 42 }), 8);
  assert.equal(fileLevel('.github/workflows/agent-review.yml'), 8);
  assert.equal(fileLevel('scripts/guard.sh'), 2);
  assert.equal(fileLevel('AGENTS.md'), 1);
  assert.equal(parseConfig(writeConfig({ tool: 'claude', level: 4, areas: [] })).level, 4);
  assert.doesNotMatch(writeConfig({ tool: 'claude', areas: [] }), /^level:/m);
  const listing = formatLevels(3);
  assert.match(listing, /^level 3 \(Guard\)/);
  assert.match(listing, /✔ L3 Guard: .* ← current/);
  assert.match(listing, / {2}L5 Tests \(TDD\)/);
  assert.match(formatLevels(null), /setup default: L3/);
});

test('level select: saved level preselected, arrows move, Enter confirms, Ctrl+C aborts', () => {
  const options = LEVELS.map((entry) => ({ value: entry.level, label: `L${entry.level} ${entry.name}` }));
  let state = initialSingle(options, 3);
  assert.equal(state.cursor, 2);
  assert.match(renderSingle('Level', state).join('\n'), /❯ ● L3 Guard/);
  state = reduceSingle(reduceSingle(state, 'down'), 'down');
  assert.equal(options[state.cursor].value, 5);
  state = reduceSingle(state, 'up');
  assert.equal(reduceSingle(state, 'enter').done, true);
  assert.equal(options[state.cursor].value, 4);
  assert.equal(reduceSingle(initialSingle(options, 1), 'up').cursor, 7, 'wraps around');
  assert.equal(reduceSingle(state, 'abort').aborted, true);
  assert.equal(initialSingle(options, 99).cursor, 0);
});

test('a new install defaults to L3: guard and CI, no worktrees, TDD, or agent CI', () => {
  const dir = tmp();
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Level: L3 \(Guard\)/);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^level: 3$/m);
  for (const rel of [...L1, ...L2_ONLY, ...L3_ONLY]) assert.ok(has(dir, rel), rel);
  for (const rel of [...L4_ONLY, ...L8_ONLY]) assert.equal(has(dir, rel), false, rel);
  const check = run(['check', '--dir', dir]).stdout;
  assert.match(check, /PASS agent-review .*n\/a \(L8; this repo is L3/);
  assert.match(check, /PASS worktree-new .*n\/a \(L4/);
  assert.match(check, /PASS ci \.github\/workflows\/ci\.yml/);
  assert.doesNotMatch(check, /WARN mutation/, 'mutation is L6');
  assert.match(read(dir, '.claude/commands/sdk/code.md'), /Below level 5: write the test with the code/);
});

test('--level 1 installs the spec flow only: no guard, git hooks, CI, or tool hooks', () => {
  const dir = tmp();
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--level', '1', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Git hooks: none at L1/);
  assert.equal(spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' }).stdout.trim(), '');
  for (const rel of L1) assert.ok(has(dir, rel), rel);
  for (const rel of [...L2_ONLY, ...L3_ONLY, ...L4_ONLY, ...L8_ONLY]) assert.equal(has(dir, rel), false, rel);
  const check = run(['check', '--dir', dir]).stdout;
  assert.match(check, /PASS guard .*n\/a \(L2/);
  assert.match(check, /PASS hooks .*n\/a \(L3/);
  assert.equal(run(['setup', '--yes', '--level', '9', '--dir', dir]).status, 2);
  assert.equal(run(['setup', '--yes', '--level', 'x', '--dir', dir]).status, 2);
});

test('an install without a level keeps everything (L8) and nothing is pruned', () => {
  const dir = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--level', '8', '--dir', dir]).status, 0);
  // What a 0.7.0 install looks like: no level line in config.yaml.
  const file = path.join(dir, 'specs-driven/config.yaml');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^# Adoption level.*\nlevel: 8\n/m, ''));
  assert.doesNotMatch(read(dir, 'specs-driven/config.yaml'), /^level:/m);
  assert.match(run(['level', '--dir', dir]).stdout, /^level 8 \(Agent CI\)/);
  const again = run(['setup', '--yes', '--dir', dir]);
  assert.equal(again.status, 0, again.stderr);
  assert.doesNotMatch(again.stdout, /removed/);
  assert.match(again.stdout, /Level: L8/);
  for (const rel of [...L1, ...L2_ONLY, ...L3_ONLY, ...L4_ONLY, ...L8_ONLY]) assert.ok(has(dir, rel), rel);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^level: 8$/m);
});

test('sdk level lists the ladder; lowering prunes unedited files of higher levels and keeps edited ones; raising restores', () => {
  const dir = tmp();
  assert.match(run(['level', '--dir', dir]).stdout, /no install yet/);
  assert.equal(run(['level', '2', '--dir', dir]).status, 2, 'no install yet');
  assert.equal(run(['setup', '--yes', '--tool', 'claude,cursor', '--platform', 'frontend', '--level', '8', '--dir', dir]).status, 0);
  const listing = run(['level', '--dir', dir]);
  assert.equal(listing.status, 0);
  assert.match(listing.stdout, /^level 8/);
  for (const entry of LEVELS) assert.match(listing.stdout, new RegExp(`L${entry.level} ${entry.name.replace(/[()]/g, '\\$&')}: `));
  const json = JSON.parse(run(['level', '--json', '--dir', dir]).stdout);
  assert.equal(json.level, 8);
  assert.equal(json.levels.length, 8);

  fs.appendFileSync(path.join(dir, 'scripts/worktree-new.sh'), '# my change\n');
  const lowered = run(['level', '2', '--dir', dir]);
  assert.equal(lowered.status, 0, lowered.stderr);
  assert.match(lowered.stdout, /removed, 1 kept \(edited, not selected\)/);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^level: 2$/m);
  for (const rel of [...L8_ONLY, ...L3_ONLY, 'scripts/worktree-prune.sh', '.claude/skills/parallel-batch/SKILL.md', '.cursor/hooks.json']) assert.equal(has(dir, rel), false, rel);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/skills/parallel-batch')), false, 'skill link pruned');
  assert.ok(has(dir, 'scripts/worktree-new.sh'), 'edited file kept');
  for (const rel of [...L1, ...L2_ONLY]) assert.ok(has(dir, rel), rel);
  assert.match(read(dir, 'specs-driven/config.yaml'), /tools:\n {2}- claude\n {2}- cursor/, 'the rest of the selection is kept');

  const raised = run(['level', 'L8', '--dir', dir]);
  assert.equal(raised.status, 0, raised.stderr);
  for (const rel of [...L1, ...L2_ONLY, ...L3_ONLY, ...L4_ONLY, ...L8_ONLY]) assert.ok(has(dir, rel), rel);
  assert.match(read(dir, 'scripts/worktree-new.sh'), /# my change/, 'edited file untouched');
  assert.equal(run(['level', '9', '--dir', dir]).status, 2);
});

test('overlaps of a level the repo does not have are not raised', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/workflows/test.yml'), 'on: [push]\njobs:\n  t:\n    steps:\n      - run: npm test\n');
  fs.mkdirSync(path.join(dir, '.husky'));
  assert.deepEqual(pendingOverlaps(dir, [], 1).map((entry) => entry.id), []);
  assert.deepEqual(pendingOverlaps(dir, [], 2).map((entry) => entry.id), ['hooks']);
  assert.deepEqual(pendingOverlaps(dir, [], 3).map((entry) => entry.id), ['ci', 'hooks']);
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--level', '1', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /overlap/);
});

test('labels follow the level', () => {
  const names = (level) => labelsFor('claude', level).map(([name]) => name);
  assert.deepEqual(names(3), ['plan-approved', 'hotfix']);
  assert.deepEqual(names(5), ['plan-approved', 'tests-approved', 'hotfix']);
  assert.deepEqual(names(8), ['plan-approved', 'tests-approved', 'hotfix', 'lint-config-approved', 'agent-ready', 'claude-review']);
});

test('doctor skips gitleaks and lefthook at L1', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'specs-driven'));
  const asked = [];
  const which = (bin) => {
    asked.push(bin);
    return true;
  };
  const sink = { write() {} };
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'tool: claude\nlevel: 1\n');
  assert.equal(await runDoctor({ tool: 'claude', stdout: sink, stderr: sink, which, authStatus: () => true, dir }), 0);
  assert.equal(asked.includes('gitleaks'), false);
  assert.equal(asked.includes('lefthook'), false);
  asked.length = 0;
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'tool: claude\n');
  await runDoctor({ tool: 'claude', stdout: sink, stderr: sink, which, authStatus: () => true, dir });
  assert.ok(asked.includes('gitleaks') && asked.includes('lefthook'), 'no level: L8 checks everything');
});

function repo(level) {
  const dir = tmp();
  const git = (...args) => spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.join(dir, 'specs-driven'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (const name of ['guard.sh', 'ci-gates.sh', 'notify.sh']) fs.copyFileSync(path.join(root, 'templates/scripts', name), path.join(dir, 'scripts', name));
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), `owner: "shinz"\n${level ? `level: ${level}\n` : ''}`);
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

test('ci-gates.sh: test freeze and trace from L5, mutation and lint-config from L6, feature-map drift at L8', () => {
  for (const level of [3, 5, 6, 8, null]) {
    const { dir, git } = repo(level);
    const before = git('rev-parse', 'HEAD').stdout.trim();
    fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("changed")\n');
    fs.writeFileSync(path.join(dir, 'eslint.config.js'), 'export default [];\n');
    git('add', '.');
    git('commit', '-q', '-m', 'edit');
    const effective = level || 8;
    const diff = gate(dir, 'diff', { BEFORE_SHA: before });
    if (effective >= 5) {
      assert.equal(diff.status, 1, `L${effective}`);
      assert.match(diff.stderr, /edited existing test/);
    } else {
      assert.equal(diff.status, 0, `L${effective}: ${diff.stderr}`);
    }
    fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("old")\n');
    git('add', '.');
    git('commit', '-q', '-m', 'revert test');
    const lint = gate(dir, 'diff', { BEFORE_SHA: before });
    assert.equal(lint.status, effective >= 6 ? 1 : 0, `L${effective} lint: ${lint.stderr}`);
    const trace = gate(dir, 'trace');
    assert.equal(trace.status, 0, trace.stderr);
    if (effective < 5) assert.match(trace.stdout, /skip trace \(L5; this repo is L3\)/);
    else assert.doesNotMatch(trace.stdout, /skip trace/);
    const mutation = gate(dir, 'mutation', { MUTATION_CMD: 'exit 1' });
    if (effective < 6) {
      assert.equal(mutation.status, 0, mutation.stderr);
      assert.match(mutation.stdout, /skip mutation \(L6/);
    } else {
      assert.equal(mutation.status, 1, `L${effective} runs MUTATION_CMD`);
    }
    // feature-map drift is L8
    fs.mkdirSync(path.join(dir, 'specs-driven/specs/health'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'specs-driven/changes'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs-driven/specs/health/spec.md'), '### REQ-health-001\n');
    fs.writeFileSync(path.join(dir, 'specs-driven/feature-map.md'), '# map\n');
    const drift = gate(dir, 'trace');
    assert.equal(drift.status, effective >= 8 ? 1 : 0, `L${effective} drift: ${drift.stderr}`);
  }
});

test('guard.sh: existing tests and the tests phase are frozen only from L5', () => {
  for (const [level, frozen] of [[3, false], [4, false], [5, true], [null, true]]) {
    const { dir } = repo(level);
    const edit = spawnSync('bash', ['scripts/guard.sh', 'edit', 'tests/old.test.js'], { cwd: dir, encoding: 'utf8', env: gateEnv });
    if (frozen) assert.match(edit.stderr, /test edit/, `L${level}`);
    else assert.doesNotMatch(edit.stderr, /test edit/, `L${level}`);
    const sed = spawnSync('bash', ['scripts/guard.sh', 'bash', 'sed -i s/a/b/ tests/old.test.js'], { cwd: dir, encoding: 'utf8', env: gateEnv });
    if (frozen) assert.match(sed.stderr, /test edit/, `L${level}`);
    else assert.doesNotMatch(sed.stderr, /test edit/, `L${level}`);
    const phase = spawnSync('bash', ['scripts/guard.sh', 'edit', 'specs-driven/changes/x/proposal.md'], { cwd: dir, encoding: 'utf8', env: { ...gateEnv, SDK_PHASE: 'tests' } });
    assert.equal(phase.status, 0, phase.stderr);
    const source = spawnSync('bash', ['scripts/guard.sh', 'edit', 'src/app.js'], { cwd: dir, encoding: 'utf8', env: { ...gateEnv, SDK_PHASE: 'tests' } });
    if (frozen) assert.match(source.stderr, /tests-approved required/, `L${level}`);
    else assert.doesNotMatch(source.stderr, /tests-approved required/, `L${level}`);
  }
});

test('notify.sh is silent below L7', () => {
  const low = repo(6);
  const quiet = spawnSync('bash', ['scripts/notify.sh', 'hi'], { cwd: low.dir, encoding: 'utf8', env: { ...gateEnv, SLACK_WEBHOOK_URL: 'http://127.0.0.1:9/never' } });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.equal(quiet.stdout, '');
  const high = repo(7);
  const loud = spawnSync('bash', ['scripts/notify.sh', 'hi'], { cwd: high.dir, encoding: 'utf8', env: gateEnv });
  assert.match(loud.stdout, /SLACK_WEBHOOK_URL is empty/);
});

test('sdk check --trace needs AC ids in tests only from L5', () => {
  const plan = (dir) => {
    assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
    const delta = path.join(dir, 'specs-driven/changes/add-health/specs/health/spec.md');
    fs.writeFileSync(delta, '## ADDED\n\n### REQ-health-001 Health\n\nWhen a client calls /health, the API shall return 200.\n\n- AC-add-health-001: GET /health returns 200.\n\nRisk: low\n');
  };
  const low = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'backend', '--level', '4', '--dir', low]).status, 0);
  plan(low);
  assert.doesNotMatch(run(['validate', 'add-health', '--trace', '--dir', low]).stdout, /trace: AC-add-health-001/);
  const high = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'backend', '--level', '5', '--dir', high]).status, 0);
  plan(high);
  assert.match(run(['validate', 'add-health', '--trace', '--dir', high]).stdout, /trace: AC-add-health-001/);
});
