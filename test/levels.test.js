import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { labelsFor } from '../src/cli.js';
import { LIMITS, limitsOf, parseConfig, writeConfig } from '../src/config.js';
import { runDoctor } from '../src/doctor.js';
import { ALL_LEVELS, DEFAULT_LEVELS, LEVELS, closeLevels, dropLevels, fileActive, formatLevels, levelsOf, migrateLevels, parseLevels } from '../src/levels.js';
import { pendingOverlaps } from '../src/overlaps.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const env = { ...process.env, SDK_SKIP_GH: '1' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-levels-'));
const run = (args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env });
const has = (dir, rel) => fs.existsSync(path.join(dir, rel));
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const ALL = '1,2,3,4,5,6,7,8';

const L1 = ['AGENTS.md', 'CLAUDE.md', 'specs-driven/config.yaml', 'specs-driven/PLAYBOOK.md', '.claude/commands/sdk.md', '.claude/skills/fix/SKILL.md', '.github/PULL_REQUEST_TEMPLATE.md', '.github/CODEOWNERS', 'scripts/sdk', 'scripts/commands.env'];
const L2 = ['.claude/settings.json', 'scripts/guard.sh', 'scripts/notify.sh', '.mcp.json', '.devcontainer/devcontainer.json'];
const L3 = ['scripts/ci-gates.sh'];
const L4 = ['scripts/worktree-new.sh', 'scripts/worktree-prune.sh'];
const L5 = ['scripts/pre-commit.sh', '.githooks/pre-commit', 'lefthook.yml', '.gitleaks.toml', '.github/workflows/ci.yml', '.github/actions/gitleaks/action.yml', 'specs-driven/ruleset.json', '.github/workflows/agent-review.yml', 'scripts/review-cap.sh'];
const L7 = ['.claude/skills/parallel-batch/SKILL.md'];
const L8 = ['.github/workflows/agent-ready.yml', 'specs-driven/agent-prompt.md'];

test('levels follow the Level-Up spec: names, cumulative closing, migration from 0.8.0, limits', () => {
  assert.deepEqual(LEVELS.map((entry) => entry.name), ['Basic Setup', 'Advanced Setup', 'Plan-First', 'Isolation', 'Enforcement', 'Spec-Driven + TDD', 'Parallel', 'Autonomous Agentic']);
  assert.deepEqual(DEFAULT_LEVELS, [1, 2, 3, 4, 5]);
  assert.deepEqual(parseLevels('5,1,L3,3'), [1, 3, 5]);
  for (const bad of ['0', '9', 'x', '', undefined]) assert.equal(parseLevels(bad), null, String(bad));
  assert.equal(levelsOf(null), null);
  assert.deepEqual(levelsOf({ tool: 'claude' }), ALL_LEVELS);
  assert.deepEqual(closeLevels([2, 6]).levels, [1, 2, 3, 4, 5, 6]);
  assert.match(closeLevels([6]).notes[0], /L2, L3, L4, L5 added: levels are cumulative/);
  assert.deepEqual(dropLevels(ALL_LEVELS, [6]), { levels: [1, 2, 3, 4, 5], extra: [7, 8] });
  assert.deepEqual(migrateLevels([1, 2, 3, 4, 5]), [1, 2, 3, 4, 5, 6], 'old L5 TDD is new L6; nothing turns off');
  assert.deepEqual(migrateLevels([1]), [1, 2, 3]);
  const old = parseConfig('schema: level-up\ntool: claude\nlevels: [1, 3]\ncomponents:\n  - devcontainer\n  - mcp\n');
  assert.deepEqual(old.levels, [1, 2, 3, 4, 5]);
  assert.deepEqual(old.components, ['mcp-db'], 'the old mcp module (database server) is mcp-db now');
  assert.equal(old.schema, 'level-up-2');
  assert.equal(fileActive('scripts/guard.sh', [1]), false);
  assert.equal(fileActive('scripts/guard.sh', [1, 2]), true);
  assert.equal(fileActive('.github/workflows/agent-ready.yml', DEFAULT_LEVELS), false);
  const text = writeConfig({ tool: 'claude', levels: [1, 2, 3], areas: [], limits: { sessions: 2 } });
  assert.match(text, /^schema: level-up-2$/m);
  assert.match(text, /^ {2}sessions: 2 #/m);
  assert.equal(limitsOf(parseConfig(text)).sessions, 2);
  assert.equal(limitsOf({}).mutationMin, LIMITS.mutationMin);
  const listing = formatLevels([1, 2, 3]);
  assert.match(listing, /^levels on: L1 L2 L3/);
  assert.match(listing, /\[off\] L6 Spec-Driven \+ TDD/);
});

test('a new install defaults to L1-L5; L6-L8 files stay out', () => {
  const dir = tmp();
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^levels: \[1, 2, 3, 4, 5\]$/m);
  for (const rel of [...L1, ...L2, ...L3, ...L4, ...L5]) assert.ok(has(dir, rel), rel);
  for (const rel of [...L7, ...L8]) assert.equal(has(dir, rel), false, rel);
  assert.equal(run(['setup', '--yes', '--dir', dir]).stdout.includes('removed'), false, 'a re-run keeps the saved selection');
});

test('--levels 1 installs L1 only; --levels 3 closes to 1-3', () => {
  const dir = tmp();
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const result = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', '1', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Git hooks: none \(L5 is off/);
  for (const rel of L1) assert.ok(has(dir, rel), rel);
  for (const rel of [...L2, ...L3, ...L4, ...L5, ...L8]) assert.equal(has(dir, rel), false, rel);
  const three = tmp();
  const closed = run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', '3', '--dir', three]);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(read(three, 'specs-driven/config.yaml'), /^levels: \[1, 2, 3\]$/m);
  for (const rel of [...L2, ...L3]) assert.ok(has(three, rel), rel);
  assert.equal(has(three, 'scripts/worktree-new.sh'), false);
});

test('sdk level add and remove are cumulative and prune unedited files', () => {
  const dir = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', ALL, '--dir', dir]).status, 0);
  assert.match(run(['level', '--dir', dir]).stdout, /^levels on: L1 L2 L3 L4 L5 L6 L7 L8/);
  fs.appendFileSync(path.join(dir, 'specs-driven/agent-prompt.md'), '# my change\n');
  const removed = run(['level', 'remove', '7', '--dir', dir]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(removed.stdout, /L8 also removed: levels are cumulative/);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^levels: \[1, 2, 3, 4, 5, 6\]$/m);
  assert.equal(has(dir, '.github/workflows/agent-ready.yml'), false);
  assert.ok(has(dir, 'specs-driven/agent-prompt.md'), 'edited file kept');
  const added = run(['level', 'add', '8', '--dir', dir]);
  assert.equal(added.status, 0, added.stderr);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^levels: \[1, 2, 3, 4, 5, 6, 7, 8\]$/m);
  assert.equal(run(['level', 'add', '9', '--dir', dir]).status, 2);
});

test('overlaps of a level that is off are not raised', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/workflows/test.yml'), 'on: [push]\njobs:\n  t:\n    steps:\n      - run: npm test\n');
  fs.mkdirSync(path.join(dir, '.husky'));
  assert.deepEqual(pendingOverlaps(dir, [], [1, 2, 3, 4]).map((entry) => entry.id), []);
  assert.deepEqual(pendingOverlaps(dir, [], DEFAULT_LEVELS).map((entry) => entry.id), ['ci', 'hooks']);
});

test('labels follow the levels', () => {
  const names = (levels) => labelsFor('claude', levels).map(([name]) => name);
  assert.deepEqual(names([1, 2]), []);
  assert.ok(names([1, 2, 3]).includes('plan-approved'));
  assert.ok(names(DEFAULT_LEVELS).includes('hotfix') && names(DEFAULT_LEVELS).includes('lint-config-approved'));
  assert.equal(names(DEFAULT_LEVELS).includes('tests-approved'), false);
  assert.ok(names([1, 2, 3, 4, 5, 6]).includes('tests-approved'));
  assert.ok(names(ALL_LEVELS).includes('agent-ready'));
});

test('doctor asks for gitleaks and lefthook only with L5', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'specs-driven'));
  const asked = [];
  const which = (name) => asked.push(name) > 0;
  const sink = { write() {} };
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'schema: level-up-2\ntool: claude\nlevels: [1, 2, 3, 4]\n');
  await runDoctor({ tool: 'claude', stdout: sink, stderr: sink, which, authStatus: () => true, dir });
  assert.equal(asked.includes('gitleaks'), false);
  asked.length = 0;
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'schema: level-up-2\ntool: claude\nlevels: [1, 2, 3, 4, 5]\n');
  await runDoctor({ tool: 'claude', stdout: sink, stderr: sink, which, authStatus: () => true, dir });
  assert.ok(asked.includes('gitleaks') && asked.includes('lefthook'));
});

function repo(levels) {
  const dir = tmp();
  const git = (...args) => spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.join(dir, 'specs-driven'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (const name of ['guard.sh', 'ci-gates.sh', 'notify.sh']) fs.copyFileSync(path.join(root, 'templates/scripts', name), path.join(dir, 'scripts', name));
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), `schema: level-up-2\nowner: "shinz"\n${levels ? `levels: [${levels}]\n` : ''}`);
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("old")\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { dir, git };
}

const gateEnv = { ...process.env, GH_TOKEN: '', PR_NUMBER: '', GITHUB_REPOSITORY: '', BASE_REF: '', PR_LABELS: '', LABEL_ACTORS: '', MUTATION_CMD: '', SLACK_WEBHOOK_URL: '', SDK_SKIP_GH: '1' };
const gate = (dir, part, extra = {}) => spawnSync('bash', ['scripts/ci-gates.sh', part], { cwd: dir, encoding: 'utf8', env: { ...gateEnv, ...extra } });

test('ci-gates.sh: lint-config L5, test freeze and mutation L6, drift L8; trace never runs mutation', () => {
  for (const levels of ['1,2,3', '1,2,3,4,5', '1,2,3,4,5,6', ALL, null]) {
    const on = (level) => (levels ? levels.split(',').includes(String(level)) : true);
    const { dir, git } = repo(levels);
    const before = git('rev-parse', 'HEAD').stdout.trim();
    const label = `levels ${levels}`;
    fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("changed")\n');
    git('commit', '-qam', 'edit test');
    const diff = gate(dir, 'diff', { BEFORE_SHA: before });
    assert.equal(diff.status, on(6) ? 1 : 0, `${label}: ${diff.stderr}`);
    fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("old")\n');
    fs.writeFileSync(path.join(dir, 'eslint.config.js'), 'export default [];\n');
    git('add', '.');
    git('commit', '-qm', 'lint config');
    const lint = gate(dir, 'diff', { BEFORE_SHA: before });
    assert.equal(lint.status, on(5) ? 1 : 0, `${label} lint: ${lint.stderr}`);
    const trace = gate(dir, 'trace', { MUTATION_CMD: 'exit 1' });
    assert.equal(trace.status, 0, `${label} trace must not run mutation: ${trace.stderr}`);
    const mutation = gate(dir, 'mutation', { MUTATION_CMD: 'exit 1' });
    assert.equal(mutation.status, on(6) ? 1 : 0, label);
    fs.mkdirSync(path.join(dir, 'specs-driven/specs/health'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'specs-driven/specs/health/spec.md'), '### REQ-health-001\n');
    fs.writeFileSync(path.join(dir, 'specs-driven/feature-map.md'), '# map\n');
    assert.equal(gate(dir, 'trace').status, on(8) ? 1 : 0, `${label} drift`);
  }
});

test('guard.sh: tests are frozen only with L6; outside-plan only with L7', () => {
  for (const [levels, frozen] of [['1,2,3', false], ['1,2,3,4,5', false], ['1,2,3,4,5,6', true], [null, true]]) {
    const { dir } = repo(levels);
    const edit = spawnSync('bash', ['scripts/guard.sh', 'edit', 'tests/old.test.js'], { cwd: dir, encoding: 'utf8', env: gateEnv });
    if (frozen) assert.match(edit.stderr, /test edit/, String(levels));
    else assert.doesNotMatch(edit.stderr, /test edit/, String(levels));
    const sed = spawnSync('bash', ['scripts/guard.sh', 'bash', 'sed -i s/a/b/ tests/old.test.js'], { cwd: dir, encoding: 'utf8', env: gateEnv });
    if (frozen) assert.match(sed.stderr, /test edit/, String(levels));
    else assert.doesNotMatch(sed.stderr, /test edit/, String(levels));
  }
});

test('notify.sh is silent unless L7 is on (an old config counts as all on)', () => {
  for (const levels of ['1,2,3,4,5,6', ALL, null]) {
    const { dir } = repo(levels);
    const out = spawnSync('bash', ['scripts/notify.sh', 'hi'], { cwd: dir, encoding: 'utf8', env: gateEnv });
    assert.equal(out.status, 0, out.stderr);
    if (!levels || levels.includes('7')) assert.match(out.stdout, /SLACK_WEBHOOK_URL is empty/, String(levels));
    else assert.equal(out.stdout, '', String(levels));
  }
});

test('validate --trace needs AC ids in tests only with L6', () => {
  const plan = (dir) => {
    assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
    const delta = path.join(dir, 'specs-driven/changes/add-health/specs/health/spec.md');
    fs.writeFileSync(delta, '## ADDED\n\n### REQ-health-001 Health\n\nWhen a client calls /health, the API shall return 200.\n\n- AC-add-health-001: GET /health returns 200.\n\nRisk: low\n');
  };
  const low = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'backend', '--levels', '1,2,3,4,5', '--dir', low]).status, 0);
  plan(low);
  assert.doesNotMatch(run(['validate', 'add-health', '--trace', '--dir', low]).stdout, /trace: AC-add-health-001/);
  const high = tmp();
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'backend', '--levels', '1,2,3,4,5,6', '--dir', high]).status, 0);
  plan(high);
  assert.match(run(['validate', 'add-health', '--trace', '--dir', high]).stdout, /trace: AC-add-health-001/);
});
