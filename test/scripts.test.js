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

// Default: a repo with one open change that the owner (shinz) approved with the plan-approved label.
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-base-'));
fs.mkdirSync(path.join(base, 'specs-driven/changes/base'), { recursive: true });
fs.writeFileSync(path.join(base, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
fs.writeFileSync(path.join(base, 'specs-driven/changes/base/design.md'), '## Files\n\n- `out.txt`\n');
const APPROVED = { PR_LABELS: 'plan-approved', LABEL_ACTORS: 'plan-approved=shinz', SDK_SKIP_GH: '1' };

function bash(script, args, opts = {}) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8', cwd: base, ...opts, env: { ...process.env, ...APPROVED, ...(opts.env || {}) } });
}

test('guard blocks destructive commands, tests, migrations, and files outside the plan', () => {
  const bad = bash(guard, ['bash', 'rm -rf /']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /destructive/);

  const ok = bash(guard, ['bash', 'echo ok']);
  assert.equal(ok.status, 0, ok.stderr);

  const dumped = bash(guard, ['bash', 'printenv']);
  assert.equal(dumped.status, 1);
  assert.match(dumped.stderr, /secret read/);
  assert.equal(bash(guard, ['bash', 'env']).status, 1);
  assert.equal(bash(guard, ['bash', 'cat .env.local']).status, 1);
  const unsetDb = bash(guard, ['bash', 'npm run migrate'], { env: { ...process.env, DATABASE_URL: '' } });
  assert.equal(unsetDb.status, 1);
  assert.match(unsetDb.stderr, /non-local/);
  const localDb = bash(guard, ['bash', 'npm run migrate'], {
    env: { ...process.env, DATABASE_URL: 'postgres://u@127.0.0.1/db' },
  });
  assert.equal(localDb.status, 0, localDb.stderr);
  const remoteDb = bash(guard, ['bash', 'npm run migrate'], {
    env: { ...process.env, DATABASE_URL: 'postgres://u@db.internal/app' },
  });
  assert.equal(remoteDb.status, 1);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps/web'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps/api'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'apps/web/health.test.js'), 'old\n');
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/design.md'),
    '## Files\n\n- `apps/api/health.js`: handler\n- `lib/inspect.ts`: parser\n- `apps/web/health.test.js`: test\n',
  );
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by: shinz\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  const testEdit = bash(guard, ['edit', 'apps/web/health.test.js'], { cwd: dir });
  assert.equal(testEdit.status, 1);
  assert.match(testEdit.stderr, /test edit/);
  const allowed = bash(guard, ['edit', 'apps/web/health.test.js'], {
    cwd: dir,
    env: { ...process.env, SDK_ALLOW_TESTS: '1', PR_LABELS: 'tests-approved,plan-approved', LABEL_ACTORS: 'tests-approved=shinz,plan-approved=shinz' },
  });
  assert.equal(allowed.status, 1, allowed.stderr);
  const ciAllow = bash(guard, ['ci', 'apps/web/health.test.js'], {
    cwd: dir,
    env: { ...process.env, SDK_ALLOW_TESTS: '1', PR_LABELS: 'tests-approved,plan-approved', LABEL_ACTORS: 'tests-approved=shinz,plan-approved=shinz' },
  });
  assert.equal(ciAllow.status, 0, ciAllow.stderr);
  const ciBot = bash(guard, ['ci', 'apps/web/health.test.js'], {
    cwd: dir,
    env: { ...process.env, SDK_ALLOW_TESTS: '1', PR_LABELS: 'tests-approved,plan-approved', LABEL_ACTORS: 'tests-approved=claude[bot],plan-approved=shinz' },
  });
  assert.equal(ciBot.status, 1);

  const migration = bash(guard, ['edit', 'db/migrations/001.sql'], { cwd: dir });
  assert.equal(migration.status, 1);

  const outside = bash(guard, ['edit', 'apps/api/other.js'], { cwd: dir });
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /outside plan/);
  const prefix = bash(guard, ['edit', 'apps/api/health.js.bak'], { cwd: dir });
  assert.equal(prefix.status, 1);
  assert.match(prefix.stderr, /outside plan/);
  const inside = bash(guard, ['edit', 'apps/api/health.js'], { cwd: dir });
  assert.equal(inside.status, 0, inside.stderr);
  const inspect = bash(guard, ['edit', 'lib/inspect.ts'], { cwd: dir });
  assert.equal(inspect.status, 0, inspect.stderr);
  assert.doesNotMatch(inspect.stderr, /test edit/);

  fs.mkdirSync(path.join(dir, 'specs-driven/changes/other-change'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/other-change/design.md'), '## Files\n\n- `apps/api/other.js`\n');
  const many = bash(guard, ['edit', 'apps/api/health.js'], { cwd: dir });
  assert.equal(many.status, 1);
  assert.match(many.stderr, /multiple open changes/);
  const chosen = bash(guard, ['edit', 'apps/api/health.js'], { cwd: dir, env: { ...process.env, SPEC_CHANGE: 'add-health' } });
  assert.equal(chosen.status, 0, chosen.stderr);
  const git = (args) =>
    spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(git(['init']).status, 0);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  assert.equal(git(['add', 'README.md']).status, 0);
  assert.equal(git(['commit', '-m', 'init']).status, 0);
  assert.equal(git(['checkout', '-b', 'add-health']).status, 0);
  const branched = bash(guard, ['edit', 'apps/api/health.js'], { cwd: dir, env: { ...process.env, SPEC_CHANGE: '' } });
  assert.equal(branched.status, 0, branched.stderr);

  const hooked = bash(guard, ['claude'], { cwd: dir, input: '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}' });
  assert.equal(hooked.status, 2);
  assert.match(hooked.stderr, /blocked:/);
  const edit = bash(guard, ['claude'], {
    cwd: dir,
    env: { ...process.env, SDK_ALLOW_TESTS: '1' },
    input: '{"tool_name":"Edit","tool_input":{"file_path":"apps/web/health.test.js"}}',
  });
  assert.equal(edit.status, 2);
  assert.match(edit.stderr, /test edit/);
  const readEnv = bash(guard, ['claude'], {
    cwd: dir,
    input: '{"tool_name":"Read","tool_input":{"file_path":".env"}}',
  });
  assert.equal(readEnv.status, 2);
  assert.match(readEnv.stderr, /secret read/);
  const cursor = bash(guard, ['cursor'], { cwd: dir, input: '{"command":"printenv"}' });
  assert.equal(cursor.status, 2);
  assert.match(cursor.stderr, /secret read/);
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

test('worktree-prune survives a squash merge and worktree-new reuses a leftover branch', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-squash-'));
  const git = (args) => {
    const result = spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'dev@example.com']);
  git(['config', 'user.name', 'Dev']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  git(['add', 'README.md']);
  git(['commit', '-m', 'init']);
  assert.equal(bash(newer, ['squashy'], { cwd: dir }).status, 0);
  const wt = path.join(dir, '.worktrees/squashy');
  fs.writeFileSync(path.join(wt, 'f.txt'), 'x\n');
  spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'add', 'f.txt'], { cwd: wt });
  spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-m', 'feat'], { cwd: wt });
  git(['merge', '--squash', 'squashy']);
  git(['commit', '-m', 'feat (#1)']);
  const pruned = bash(prune, ['squashy'], { cwd: dir });
  assert.equal(pruned.status, 0, pruned.stderr);
  assert.match(pruned.stdout, /kept the branch/);
  assert.match(pruned.stdout, /git branch -D squashy/);
  assert.equal(fs.existsSync(wt), false, 'worktree removed');
  const again = bash(newer, ['squashy'], { cwd: dir });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.existsSync(path.join(dir, '.worktrees/squashy/.worktree.env')), true);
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
  git(['config', 'user.email', 'dev@example.com']);
  git(['config', 'user.name', 'Dev']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=local\n');
  fs.writeFileSync(path.join(dir, '.env.example'), 'EXAMPLE=1\n');
  git(['add', 'README.md']);
  git(['commit', '-m', 'init']);

  const created = bash(newer, ['feature-a'], { cwd: dir });
  assert.equal(created.status, 0, created.stderr);
  const env = fs.readFileSync(path.join(dir, '.worktrees/feature-a/.worktree.env'), 'utf8');
  assert.match(env, /PORT=\d+/);
  assert.match(env, /DB_SCHEMA=wt_feature_a/);
  assert.match(env, /REDIS_PREFIX=wt_feature_a:/);
  assert.match(env, /STORAGE_DIR=/);
  assert.match(env, /CACHE_DIR=/);
  assert.equal(fs.readFileSync(path.join(dir, '.worktrees/feature-a/.env'), 'utf8'), 'TOKEN=local\n');
  assert.match(env, /BROWSER_PROFILE_DIR=/);
  assert.equal(fs.existsSync(path.join(dir, '.worktrees/feature-a/.local/browser-profile')), true);
  assert.equal(fs.readFileSync(path.join(dir, '.worktrees/feature-a/.env.example'), 'utf8'), 'EXAMPLE=1\n');

  // A manual `git worktree add` and a different user.email still count toward the cap.
  assert.equal(bash(newer, ['feature-b'], { cwd: dir }).status, 0);
  const raw = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  assert.equal(raw(['-c', 'user.email=dev@example.com', 'worktree', 'add', '-q', '-b', 'manual', path.join(dir, '.worktrees/manual')]).status, 0);
  assert.equal(raw(['config', 'user.email', 'other@example.com']).status, 0);
  const capped = bash(newer, ['feature-d'], { cwd: dir });
  assert.equal(capped.status, 1);
  assert.match(capped.stderr, /3/);

  git(['merge', '--no-ff', 'feature-a', '-m', 'merge feature-a']);
  const removed = bash(prune, ['feature-a'], { cwd: dir });
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(fs.existsSync(path.join(dir, '.worktrees/feature-a')), false);
});

test('guard relativizes absolute paths and blocks shell bypasses', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  const dir = path.join(parent, 'test', 'migrations', 'repo');
  fs.mkdirSync(path.join(dir, 'apps/api'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests/a.test.js'), 'old\n');
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/design.md'),
    '## Files\n\n- `apps/api/health.js`\n',
  );
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by: shinz\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  const git = (args) =>
    spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(git(['init']).status, 0);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  assert.equal(git(['add', 'README.md']).status, 0);
  assert.equal(git(['commit', '-m', 'init']).status, 0);
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  if (branch !== 'main' && branch !== 'master') {
    assert.equal(git(['checkout', '-b', 'main']).status, 0);
  }

  const absolute = path.join(dir, 'apps/api/health.js');
  const edited = bash(guard, ['claude'], {
    cwd: dir,
    input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: absolute } }),
  });
  assert.equal(edited.status, 0, edited.stderr);

  const commitMsg = bash(guard, ['bash', 'git commit -m "add migration"'], { cwd: dir });
  assert.equal(commitMsg.status, 0, commitMsg.stderr);
  const remote = bash(guard, ['bash', 'npm run migrate'], {
    cwd: dir,
    env: { ...process.env, DATABASE_URL: 'postgres://user:localhost@prod.example/db' },
  });
  assert.equal(remote.status, 1);
  assert.match(remote.stderr, /non-local/);
  const local = bash(guard, ['bash', 'npm run migrate'], {
    cwd: dir,
    env: { ...process.env, DATABASE_URL: 'postgres://user:secret@localhost:5432/db' },
  });
  assert.equal(local.status, 0, local.stderr);

  for (const command of ['cat < .env', 'python -c "open(\'.env\')"', 'cp .env /tmp/x', 'echo $SECRET', 'rm -rf ~', 'rm -fr /']) {
    const blocked = bash(guard, ['bash', command], { cwd: dir });
    assert.equal(blocked.status, 1, command);
  }
  assert.equal(bash(guard, ['bash', 'cat .env.example'], { cwd: dir }).status, 0);
  const sed = bash(guard, ['bash', "sed -i 's/a/b/' tests/a.test.js"], { cwd: dir });
  assert.equal(sed.status, 1);
  assert.match(sed.stderr, /test edit/);
  const redirect = bash(guard, ['bash', 'echo x > apps/api/other.js'], { cwd: dir });
  assert.equal(redirect.status, 1);
  assert.match(redirect.stderr, /outside plan/);
  assert.equal(bash(guard, ['bash', 'git commit --no-verify -m ok'], { cwd: dir }).status, 1);
  assert.equal(bash(guard, ['bash', 'LEFTHOOK=0 git commit -m ok'], { cwd: dir }).status, 1);
  assert.equal(bash(guard, ['bash', 'git config core.hooksPath /tmp/hooks'], { cwd: dir }).status, 1);
  const forced = bash(guard, ['bash', 'git push --force origin main'], { cwd: dir });
  assert.equal(forced.status, 1);
  assert.match(forced.stderr, /force push/);
  assert.equal(git(['checkout', '-b', 'feature-a']).status, 0);
  const leased = bash(guard, ['bash', 'git push --force-with-lease origin feature-a'], { cwd: dir });
  assert.equal(leased.status, 1);
  assert.match(leased.stderr, /force push/);
  const clustered = bash(guard, ['bash', 'git push -uf origin feature-a'], { cwd: dir });
  assert.equal(clustered.status, 1);
  const plainPush = bash(guard, ['bash', 'git push -u origin feature-a'], { cwd: dir });
  assert.equal(plainPush.status, 0, plainPush.stderr);
  const noVerifyShort = bash(guard, ['bash', 'git commit -n -m ok'], { cwd: dir });
  assert.equal(noVerifyShort.status, 1);
  assert.match(noVerifyShort.stderr, /hook bypass/);
  const plusRef = bash(guard, ['bash', 'git push origin +main'], { cwd: dir });
  assert.equal(plusRef.status, 1);
  assert.match(plusRef.stderr, /force push/);
  for (const command of ['tee tests/a.test.js', 'rm tests/a.test.js', 'git rm tests/a.test.js', 'mv tests/a.test.js apps/api/x.js']) {
    const blocked = bash(guard, ['bash', command], { cwd: dir });
    assert.equal(blocked.status, 1, command);
    assert.match(blocked.stderr, /test edit/, command);
  }
  const deleted = bash(guard, ['cursor'], {
    cwd: dir,
    input: JSON.stringify({ tool_name: 'Delete', tool_input: { file_path: 'tests/a.test.js' } }),
  });
  assert.equal(deleted.status, 2);
  assert.match(deleted.stderr, /test edit/);
  assert.match(fs.readFileSync(path.join(root, 'templates/hooks/cursor-hooks.json'), 'utf8'), /Delete/);

  const patch = bash(guard, ['codex'], {
    cwd: dir,
    input: JSON.stringify({
      tool_name: 'apply_patch',
      tool_input: { command: '*** Update File: apps/api/health.js\n+rm -rf /\n' },
    }),
  });
  assert.equal(patch.status, 0, patch.stderr);
  const patchOut = bash(guard, ['codex'], {
    cwd: dir,
    input: JSON.stringify({
      tool_name: 'apply_patch',
      tool_input: { command: '*** Add File: apps/api/other.js\n+x\n' },
    }),
  });
  assert.equal(patchOut.status, 2);
  assert.match(patchOut.stderr, /outside plan/);

  const example = bash(guard, ['kiro'], {
    cwd: dir,
    input: JSON.stringify({ tool_name: 'fs_read', tool_input: { operations: [{ path: '.env.example' }] } }),
  });
  assert.equal(example.status, 0, example.stderr);
  const secret = bash(guard, ['kiro'], {
    cwd: dir,
    input: JSON.stringify({ tool_name: 'fs_read', tool_input: { operations: [{ path: '.env' }] } }),
  });
  assert.equal(secret.status, 2);
  const shell = bash(guard, ['cursor'], {
    cwd: dir,
    input: JSON.stringify({ tool_name: 'Shell', tool_input: { command: 'printenv' } }),
  });
  assert.equal(shell.status, 2);
  const protectedEdit = bash(guard, ['claude'], {
    cwd: dir,
    input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'scripts/guard.sh' } }),
  });
  assert.equal(protectedEdit.status, 2);
  assert.match(protectedEdit.stderr, /protected config/);
  const approval = bash(guard, ['claude'], {
    cwd: dir,
    input: JSON.stringify({
      tool_name: 'Edit',
      tool_input: { file_path: 'specs-driven/changes/add-health/proposal.md', new_string: 'Approved-by: agent' },
    }),
  });
  assert.equal(approval.status, 2);
  assert.match(approval.stderr, /Approved-by/);
});

test('guard blocks source edits until an owner approves, and design globs match', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-approve-'));
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps/api/nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/design.md'),
    '## Files\n\n- `apps/api/**`\n- `lib/*.ts`\n- `apps/web/`\n',
  );
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by:\n');
  const blocked = bash(guard, ['edit', 'apps/api/nested/health.js'], { cwd: dir, env: { PR_LABELS: '' } });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /not approved/);
  assert.match(blocked.stdout, /SLACK_WEBHOOK_URL is empty/);

  const stranger = bash(guard, ['edit', 'apps/api/nested/health.js'], { cwd: dir, env: { LABEL_ACTORS: 'plan-approved=ada' } });
  assert.equal(stranger.status, 1);
  assert.match(stranger.stderr, /not approved/);

  // Approved-by in proposal.md is a record, not proof: an agent could have written it.
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by: shinz\n');
  const selfApproved = bash(guard, ['edit', 'apps/api/nested/health.js'], { cwd: dir, env: { PR_LABELS: '' } });
  assert.equal(selfApproved.status, 1);
  assert.match(selfApproved.stderr, /not approved/);

  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by: shinz\n');
  const nested = bash(guard, ['edit', 'apps/api/nested/health.js'], { cwd: dir });
  assert.equal(nested.status, 0, nested.stderr);
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'lib/inspect.ts'), '');
  const glob = bash(guard, ['edit', 'lib/inspect.ts'], { cwd: dir });
  assert.equal(glob.status, 0, glob.stderr);
  const wrong = bash(guard, ['edit', 'lib/inspect.js'], { cwd: dir });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /outside plan/);
  fs.mkdirSync(path.join(dir, 'apps/web/pages'), { recursive: true });
  const dirMatch = bash(guard, ['edit', 'apps/web/pages/home.js'], { cwd: dir });
  assert.equal(dirMatch.status, 0, dirMatch.stderr);

  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by:\n');
  const labeled = bash(guard, ['edit', 'apps/api/nested/health.js'], {
    cwd: dir,
    env: { ...process.env, PR_LABELS: 'plan-approved', LABEL_ACTORS: 'plan-approved=shinz' },
  });
  assert.equal(labeled.status, 0, labeled.stderr);
  const ask = bash(guard, ['edit', 'apps/api/nested/health.js'], {
    cwd: dir,
    env: { ...process.env, SDK_PHASE: 'ask' },
  });
  assert.equal(ask.status, 1);
  assert.match(ask.stderr, /read-only/);
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/_scratch'), { recursive: true });
  const note = bash(guard, ['edit', 'specs-driven/changes/_scratch/notes.md'], {
    cwd: dir,
    env: { ...process.env, SDK_PHASE: 'ask' },
  });
  assert.equal(note.status, 0, note.stderr);
});
