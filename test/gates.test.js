import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gates = path.join(root, 'templates/scripts/ci-gates.sh');
const preCommit = path.join(root, 'templates/scripts/pre-commit.sh');

function git(dir, args) {
  const result = spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return result;
}

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-'));
  git(dir, ['init']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  // Approvals count only from a listed owner.
  fs.mkdirSync(path.join(dir, 'specs-driven'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  git(dir, ['add', 'README.md', 'specs-driven/config.yaml']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
}

function run(dir, env = {}) {
  return spawnSync('bash', [gates], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GH_TOKEN: '',
      PR_NUMBER: '',
      GITHUB_REPOSITORY: '',
      BEFORE_SHA: '',
      BASE_REF: '',
      PR_LABELS: '',
      LABEL_ACTORS: '',
      PLAN_HUMAN_APPROVAL: '',
      PLAN_APPROVER: '',
      MUTATION_CMD: '',
      ...env,
    },
  });
}

function head(dir) {
  return git(dir, ['rev-parse', 'HEAD']).stdout.trim();
}

test('push diff uses BEFORE_SHA and catches suppressions', () => {
  const dir = repo();
  const before = head(dir);
  fs.writeFileSync(path.join(dir, 'app.js'), '/* eslint-disable no-console */\n@SuppressWarnings("raw")\n# noqa\nphpcs:ignore\nrubocop:disable\n');
  git(dir, ['add', 'app.js']);
  git(dir, ['commit', '-m', 'suppress']);
  const result = run(dir, { BEFORE_SHA: before });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /new suppression/);
});

test('labels match exactly and a human label is required to delete a test', () => {
  const dir = repo();
  const before = head(dir);
  fs.writeFileSync(path.join(dir, 'eslint.config.js'), 'export default [];\n');
  git(dir, ['add', 'eslint.config.js']);
  git(dir, ['commit', '-m', 'lint']);
  const fuzzy = run(dir, { BEFORE_SHA: before, PR_LABELS: 'not-lint-config-approved' });
  assert.equal(fuzzy.status, 1);
  assert.match(fuzzy.stderr, /lint-config-approved/);
  const exact = run(dir, { BEFORE_SHA: before, PR_LABELS: 'lint-config-approved' });
  assert.equal(exact.status, 0, exact.stderr);

  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/health.test.js'), 'it("ok")\n');
  git(dir, ['add', 'tests/health.test.js']);
  git(dir, ['commit', '-m', 'test']);
  const base = head(dir);
  git(dir, ['rm', 'tests/health.test.js']);
  git(dir, ['commit', '-m', 'drop test']);
  const deleted = run(dir, { BEFORE_SHA: base, PR_LABELS: 'tests-approved-extra' });
  assert.equal(deleted.status, 1);
  assert.match(deleted.stderr, /deleted test/);
  const bot = run(dir, {
    BEFORE_SHA: base,
    PR_LABELS: 'tests-approved',
    LABEL_ACTORS: 'tests-approved=claude[bot]',
  });
  assert.equal(bot.status, 1);
  const human = run(dir, {
    BEFORE_SHA: base,
    PR_LABELS: 'tests-approved',
    LABEL_ACTORS: 'tests-approved=shinz',
  });
  assert.equal(human.status, 0, human.stderr);
});

test('editing an existing test still fails when deletion is allowed', () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/health.test.js'), 'it("ok")\n');
  git(dir, ['add', 'tests/health.test.js']);
  git(dir, ['commit', '-m', 'test']);
  const before = head(dir);
  fs.writeFileSync(path.join(dir, 'tests/health.test.js'), 'it("changed")\n');
  git(dir, ['add', 'tests/health.test.js']);
  git(dir, ['commit', '-m', 'edit test']);
  const allowed = run(dir, {
    BEFORE_SHA: before,
    PR_LABELS: 'tests-approved',
    LABEL_ACTORS: 'tests-approved=shinz',
  });
  assert.equal(allowed.status, 0, allowed.stderr);
  const blocked = run(dir, { BEFORE_SHA: before, PR_LABELS: 'tests-approved', LABEL_ACTORS: 'tests-approved=claude[bot]' });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /edited existing test/);
});

test('a growing phpstan baseline fails', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'phpstan-baseline.neon'), 'a\n');
  git(dir, ['add', 'phpstan-baseline.neon']);
  git(dir, ['commit', '-m', 'base']);
  const before = head(dir);
  fs.writeFileSync(path.join(dir, 'phpstan-baseline.neon'), 'a\nb\nc\n');
  git(dir, ['add', 'phpstan-baseline.neon']);
  git(dir, ['commit', '-m', 'grow']);
  const grew = run(dir, { BEFORE_SHA: before });
  assert.equal(grew.status, 1);
  assert.match(grew.stderr, /baseline grew/);
});

test('a failing TEST_CMD or LINT_CMD makes ci-gates exit non-zero', () => {
  const dir = repo();
  const testCmd = spawnSync('bash', [gates, 'test'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, TEST_CMD: 'false', LINT_CMD: 'false' },
  });
  assert.notEqual(testCmd.status, 0);
  const lintCmd = spawnSync('bash', [gates, 'lint'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, LINT_CMD: 'false' },
  });
  assert.notEqual(lintCmd.status, 0);
  const all = spawnSync('bash', [gates], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, TEST_CMD: 'false' },
  });
  assert.notEqual(all.status, 0);
});

test('mutation score is enforced and is not part of pre-commit', () => {
  const dir = repo();
  assert.doesNotMatch(fs.readFileSync(preCommit, 'utf8'), /MUTATION/);
  const low = run(dir, { MUTATION_CMD: 'printf "MUTATION_SCORE=69\\n"' });
  assert.equal(low.status, 1);
  assert.match(low.stderr, /below 70/);
  const high = run(dir, { MUTATION_CMD: "printf '%s\\n' 'Mutation score: 82%' '100% processed'" });
  assert.equal(high.status, 0, high.stderr);
  const custom = run(dir, {
    MUTATION_CMD: "printf '%s\\n' '100% processed' 'Mutation score: 81%'",
    MUTATION_SCORE_REGEX: 'Mutation score: ([0-9.]+)%',
  });
  assert.equal(custom.status, 0, custom.stderr);
  const skipped = run(dir, { MUTATION_CMD: '<MUTATION_CMD>' });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /skip mutation/);
});

test('trace requires each AC in a test file and plan approval is human', () => {
  const dir = repo();
  const before = head(dir);
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    'Approved-by: shinz\n',
  );
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/spec.md'), 'AC-001\n');
  git(dir, ['add', 'specs-driven']);
  git(dir, ['commit', '-m', 'plan']);
  const missing = run(dir, { BEFORE_SHA: before });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Approved-by|trace: AC-001/);

  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/health.test.js'), 'describe("AC-add-health-001", () => {});\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/spec.md'), 'AC-add-health-001\n');
  git(dir, ['add', 'tests/health.test.js']);
  git(dir, ['commit', '-m', 'trace']);
  const agent = run(dir, { BEFORE_SHA: before, PLAN_HUMAN_APPROVAL: '1', PLAN_APPROVER: 'agent' });
  assert.equal(agent.status, 1);
  assert.match(agent.stderr, /Approved-by/);
  const human = run(dir, { BEFORE_SHA: before, PLAN_HUMAN_APPROVAL: '1', PLAN_APPROVER: 'shinz' });
  assert.equal(human.status, 0, human.stderr);
});

test('tests created in the PR are frozen at the approval commit', () => {
  const dir = repo();
  const base = head(dir);
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/new.test.js'), 'it("AC")\n');
  git(dir, ['add', 'tests/new.test.js']);
  git(dir, ['commit', '-m', 'new test']);
  const approved = head(dir);
  fs.writeFileSync(path.join(dir, 'tests/new.test.js'), 'it("edited")\n');
  git(dir, ['add', 'tests/new.test.js']);
  git(dir, ['commit', '-m', 'edit new test']);
  const changed = run(dir, {
    BEFORE_SHA: base,
    PR_LABELS: 'tests-approved',
    LABEL_ACTORS: 'tests-approved=shinz',
    TESTS_APPROVED_SHA: approved,
  });
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /edited test after tests-approved/);
  const same = run(dir, {
    BEFORE_SHA: base,
    PR_LABELS: 'tests-approved',
    LABEL_ACTORS: 'tests-approved=shinz',
    TESTS_APPROVED_SHA: head(dir),
  });
  assert.equal(same.status, 0, same.stderr);
});

test('lint-config-approved must be added by an owner when the actor is known', () => {
  const dir = repo();
  const before = head(dir);
  fs.writeFileSync(path.join(dir, 'eslint.config.js'), 'export default [];\n');
  git(dir, ['add', 'eslint.config.js']);
  git(dir, ['commit', '-m', 'lint']);
  fs.mkdirSync(path.join(dir, 'specs-driven'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  const bot = run(dir, {
    BEFORE_SHA: before,
    PR_LABELS: 'lint-config-approved',
    LABEL_ACTORS: 'lint-config-approved=claude[bot]',
  });
  assert.equal(bot.status, 1);
  assert.match(bot.stderr, /owner/);
  const stranger = run(dir, {
    BEFORE_SHA: before,
    PR_LABELS: 'lint-config-approved',
    LABEL_ACTORS: 'lint-config-approved=ada',
  });
  assert.equal(stranger.status, 1);
  const owner = run(dir, {
    BEFORE_SHA: before,
    PR_LABELS: 'lint-config-approved',
    LABEL_ACTORS: 'lint-config-approved=shinz',
  });
  assert.equal(owner.status, 0, owner.stderr);
});

test('untouched template deltas do not fail trace, and feature map drift does', () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health/specs/health'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/specs/health/spec.md'),
    'When <TRIGGER>, the system shall <RESPONSE>.\n\n- AC-add-health-001: <OBSERVABLE_RESULT>\n',
  );
  const skipped = spawnSync('bash', [gates, 'trace'], { cwd: dir, encoding: 'utf8', env: { ...process.env, MUTATION_CMD: '' } });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /untouched template/);

  fs.mkdirSync(path.join(dir, 'specs-driven/specs/health'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/specs/health/spec.md'), '### REQ-001 Health\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/feature-map.md'), '| Feature (spec) | Criteria met | Risk | Evidence | Deviations |\n| (none) | none | low | none | none |\n');
  const drift = spawnSync('bash', [gates, 'trace'], { cwd: dir, encoding: 'utf8', env: { ...process.env, MUTATION_CMD: '' } });
  assert.equal(drift.status, 1);
  assert.match(drift.stderr, /feature map drift: REQ-001/);
});

test('tests-approved uses the commit at label time and fails when none resolves', () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/health.test.js'), 'it("ok")\n');
  git(dir, ['add', 'tests/health.test.js']);
  git(dir, ['commit', '-m', 'test']);
  const approved = head(dir);
  fs.writeFileSync(path.join(dir, 'tests/health.test.js'), 'it("changed")\n');
  git(dir, ['add', 'tests/health.test.js']);
  git(dir, ['commit', '-m', 'edit']);
  const later = head(dir);
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-sha-'));
  const gh = path.join(bin, 'gh');
  fs.writeFileSync(
    gh,
    `#!/bin/sh
case "$*" in
  *created_at*) printf '%s\\n' '2026-01-01T00:00:00Z' ;;
  *issues/*/events*) printf '%s\\n' 'tests-approved=shinz' ;;
  *pulls/*/commits*)
    printf '%s\\t%s\\n' '${approved}' '2026-01-01T00:00:00Z'
    printf '%s\\t%s\\n' '${later}' '2026-02-01T00:00:00Z'
    ;;
  *commit_id*) printf '%s\\n' '${later}' ;;
  *reviews*) printf '%s\\n' 'shinz' ;;
esac
`,
  );
  fs.chmodSync(gh, 0o755);
  const env = {
    GH_TOKEN: 'x',
    PR_NUMBER: '7',
    GITHUB_REPOSITORY: 'acme/app',
    PR_LABELS: 'tests-approved',
    PATH: `${bin}:${process.env.PATH}`,
  };
  const frozen = run(dir, env);
  assert.equal(frozen.status, 1, `${frozen.stdout}\n${frozen.stderr}`);
  assert.match(frozen.stderr, /edited test after tests-approved/);

  fs.writeFileSync(gh, '#!/bin/sh\nexit 0\n');
  const missing = run(dir, env);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no commit could be resolved/);
});

test('boundary is skipped with a stack suggestion and hotfix skips mutation', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app"}\n');
  const boundary = spawnSync('bash', [gates, 'boundary'], { cwd: dir, encoding: 'utf8', env: { ...process.env, BOUNDARY_CMD: '' } });
  assert.equal(boundary.status, 0, boundary.stderr);
  assert.match(boundary.stdout, /depcruise/);
  const hotfix = run(dir, { CI_LANE: 'hotfix', MUTATION_CMD: 'false' });
  assert.equal(hotfix.status, 0, hotfix.stderr);
  assert.match(hotfix.stdout, /skip mutation \(hotfix\)/);
});

test('L3: a plan edited after plan-approved needs the label again', () => {
  const dir = repo();
  const base = head(dir);
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-x/design.md'), '## Files\n\n- `a.js`\n- `b.js`\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', 'plan']);
  const approved = head(dir);
  fs.writeFileSync(path.join(dir, 'a.js'), '1\n');
  fs.writeFileSync(path.join(dir, 'b.js'), '1\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', 'code']);
  const env = { BEFORE_SHA: base, PR_LABELS: 'plan-approved', LABEL_ACTORS: 'plan-approved=shinz', PLAN_APPROVED_SHA: approved };
  const ok = run(dir, env);
  assert.doesNotMatch(ok.stderr, /plan changed/, ok.stderr);
  fs.appendFileSync(path.join(dir, 'specs-driven/changes/add-x/design.md'), '- `c.js`\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', 'replan']);
  const stale = run(dir, env);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /plan changed after plan-approved \(add-x\)/);
  assert.equal(run(dir, { ...env, PLAN_APPROVED_SHA: head(dir) }).stderr.includes('plan changed'), false);
});
