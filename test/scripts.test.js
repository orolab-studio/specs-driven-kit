import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const guard = path.join(root, 'templates/scripts/guard.sh');
const newer = path.join(root, 'templates/scripts/worktree-new.sh');
const prune = path.join(root, 'templates/scripts/worktree-prune.sh');

function bash(script, args, opts = {}) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8', ...opts });
}

test('guard blocks destructive commands, tests, migrations, and files outside the plan', () => {
  const bad = bash(guard, ['bash', 'rm -rf /']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /destructive/);

  const ok = bash(guard, ['bash', 'echo ok']);
  assert.equal(ok.status, 0, ok.stderr);

  const testEdit = bash(guard, ['edit', 'apps/web/health.test.js']);
  assert.equal(testEdit.status, 1);
  const allowed = bash(guard, ['edit', 'apps/web/health.test.js'], { env: { ...process.env, SDK_ALLOW_TESTS: '1' } });
  assert.equal(allowed.status, 0, allowed.stderr);

  const migration = bash(guard, ['edit', 'db/migrations/001.sql']);
  assert.equal(migration.status, 1);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/design.md'), '## Files\n\n- `apps/api/health.js`: handler\n');
  const outside = bash(guard, ['edit', 'apps/api/other.js'], { cwd: dir });
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /outside plan/);
  const inside = bash(guard, ['edit', 'apps/api/health.js'], { cwd: dir });
  assert.equal(inside.status, 0, inside.stderr);

  const hooked = bash(guard, ['claude'], { input: '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}' });
  assert.equal(hooked.status, 2);
  assert.match(hooked.stderr, /blocked:/);
  const edit = bash(guard, ['claude'], {
    input: '{"tool_name":"Edit","tool_input":{"file_path":"src/app.test.js"}}',
  });
  assert.equal(edit.status, 2);
  assert.match(edit.stderr, /test edit/);
  const kiro = bash(guard, ['kiro'], {
    input: '{"tool_name":"execute_bash","tool_input":{"command":"rm -rf /"}}',
  });
  assert.equal(kiro.status, 2);
});

test('commit scan fails closed without gitleaks unless SDK_SKIP_GITLEAKS=1', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  const git = (args) =>
    spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
  assert.equal(git(['init']).status, 0);
  fs.writeFileSync(path.join(dir, 'README.md'), 'ok\n');
  assert.equal(git(['add', 'README.md']).status, 0);
  assert.equal(git(['commit', '-m', 'init']).status, 0);
  fs.writeFileSync(path.join(dir, 'leak.txt'), 'AKIA0123456789ABCDEF\n');
  assert.equal(git(['add', 'leak.txt']).status, 0);
  const env = { ...process.env, PATH: '/usr/bin:/bin', SDK_SKIP_GITLEAKS: '' };
  const missing = bash(guard, ['commit'], { cwd: dir, env });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /SDK_SKIP_GITLEAKS=1/);
  const skipped = bash(guard, ['commit'], { cwd: dir, env: { ...env, SDK_SKIP_GITLEAKS: '1' } });
  assert.equal(skipped.status, 1);
  assert.match(skipped.stderr, /secret in commit/);
});

test('worktree-new assigns isolation env and prune removes a merged branch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'));
  const git = (args) => {
    const result = spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
  };
  git(['init']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=local\n');
  git(['add', 'README.md']);
  git(['commit', '-m', 'init']);

  const created = bash(newer, ['feature-a'], { cwd: dir });
  assert.equal(created.status, 0, created.stderr);
  const env = fs.readFileSync(path.join(dir, '.worktrees/feature-a/.worktree.env'), 'utf8');
  assert.match(env, /PORT=\d+/);
  assert.match(env, /DB_SCHEMA=wt_feature_a/);
  assert.match(env, /REDIS_PREFIX=wt_feature_a:/);
  assert.match(env, /STORAGE_DIR=/);
  assert.equal(fs.readFileSync(path.join(dir, '.worktrees/feature-a/.env'), 'utf8'), 'TOKEN=local\n');

  for (const name of ['feature-b', 'feature-c']) {
    const next = bash(newer, [name], { cwd: dir });
    assert.equal(next.status, 0, next.stderr);
  }
  const capped = bash(newer, ['feature-d'], { cwd: dir });
  assert.equal(capped.status, 1);
  assert.match(capped.stderr, /3/);

  git(['merge', '--no-ff', 'feature-a', '-m', 'merge feature-a']);
  const removed = bash(prune, ['feature-a'], { cwd: dir });
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(fs.existsSync(path.join(dir, '.worktrees/feature-a')), false);
});
