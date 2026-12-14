import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const templates = fileURLToPath(new URL('../templates/scripts/', import.meta.url));

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-init-guard-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, SDK_SKIP_GH: '1', PR_LABELS: '', LABEL_ACTORS: '', SDK_PHASE: '' };
  const git = (...args) => spawnSync('git', ['-c', 'user.name=SDK test', '-c', 'user.email=sdk@example.com', ...args], { cwd: dir, env, encoding: 'utf8' });
  const put = (rel, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  };
  const hook = (tool_name, tool_input, options = {}) => spawnSync('bash', [path.join(templates, 'guard.sh'), 'claude'], {
    input: JSON.stringify({ tool_name, tool_input, cwd: dir }),
    encoding: 'utf8', cwd: dir, env: { ...env, ...options },
  });
  const command = (cmd) => hook('Bash', { command: cmd });
  const edit = (file_path, options) => hook('Write', { file_path, content: 'init draft\n' }, options);
  assert.equal(git('init', '-q').status, 0);
  put('specs-driven/config.yaml', 'schema: level-up-2\nlevels: [1, 2, 3, 4, 5, 6]\nlimits:\n  sessions: 1\n');
  return { dir, env, git, put, command, edit };
}

test('init authoring permits only untouched kit docs and new baseline specs', t => {
  const { put, edit, command } = fixture(t);
  const sample = '# kit example\n';
  const sha = crypto.createHash('sha256').update(sample).digest('hex');
  put('specs-driven/manifest.json', JSON.stringify({ version: 1, files: { 'REVIEW.md': sha, '.claude/rules/web.md': sha } }));
  put('REVIEW.md', sample);
  put('.claude/rules/web.md', sample);
  put('.claude/rules/custom.md', 'My rules\n');
  assert.equal(edit('REVIEW.md', { SDK_PHASE: 'init' }).status, 2);
  assert.equal(command('bash scripts/sdk phase init').status, 0);
  put('.sdk/phase', 'init\n'); // CLI runtime marker; the hook may not write it.
  for (const file of ['REVIEW.md', '.claude/rules/web.md', 'specs-driven/specs/checkout/spec.md']) {
    const result = edit(file);
    assert.equal(result.status, 0, result.stderr);
  }
  for (const file of ['apps/web/src/app.ts', '.github/workflows/ci.yml', '.claude/settings.json',
    'scripts/commands.env', 'specs-driven/config.yaml', '.sdk/phase', 'specs-driven/manifest.json', '.claude/rules/custom.md']) {
    assert.equal(edit(file).status, 2, file);
  }
  for (const cmd of ['init --plan', 'init --apply', 'init --finish', 'init --review', "init --verify 'TEST_CMD=pnpm test'"]) {
    const result = command(`bash scripts/sdk ${cmd}`);
    assert.equal(result.status, 0, result.stderr);
  }
  for (const cmd of ['init', 'init --apply --dir ../other', 'init --approve-levels 1,2,3,4,5', 'phase init --dir ../other']) {
    assert.equal(command(`bash scripts/sdk ${cmd}`).status, 2, cmd);
  }
  put('REVIEW.md', '# project-written rules\n');
  assert.equal(edit('REVIEW.md').status, 2);
  put('.sdk/phase', 'ask\n');
  assert.equal(edit('.claude/rules/web.md').status, 2);
});

test('L4 counts the kit task directory but not Claude worktrees', t => {
  const { dir, env, git, put, edit } = fixture(t);
  put('specs-driven/manifest.json', '{"version":1,"files":{}}');
  put('README.md', 'hi\n');
  assert.equal(git('add', '.').status, 0);
  assert.equal(git('commit', '-qm', 'init').status, 0);
  const add = (...args) => git('worktree', 'add', '-q', '--detach', ...args);
  for (const rel of ['.claude/worktrees/session-a', '.claude/worktrees/session-b']) assert.equal(add(rel).status, 0);
  put('.sdk/phase', 'init\n');
  const baseline = edit('specs-driven/specs/checkout/spec.md');
  assert.equal(baseline.status, 0, baseline.stderr);
  const newTree = spawnSync('bash', [path.join(templates, 'worktree-new.sh'), 'kit-task'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(newTree.status, 0, newTree.stderr);
  const full = spawnSync('bash', [path.join(templates, 'worktree-new.sh'), 'another-task'], { cwd: dir, env, encoding: 'utf8' });
  assert.match(full.stderr, /Already 1 task worktrees/);
  assert.equal(add('.worktrees/kit-manual').status, 0);
  assert.match(edit('specs-driven/specs/checkout/spec.md').stderr, /2 task worktrees, limit 1/);
});

test('bash reads use lexer segments, not quoted / heredoc data', t => {
  const { command } = fixture(t);
  for (const cmd of [
    'grep -e "a|b" README.md | head -n 1',
    'grep --regexp=".env" README.md',
    'printf "%s\\n" "literal .env; literal && literal | here"',
    "cat <<'EOF'\nconfig=.env; this is data\nEOF\ncat README.md",
    "cat <<-'EOF'\n\tconfig=.env\n\tEOF",
  ]) {
    const result = command(cmd);
    assert.equal(result.status, 0, result.stderr);
  }
  for (const cmd of ['cat ".env"', 'grep -e DOCS ".env"', 'grep -f ".env" README.md', 'cat<".env"']) {
    assert.match(command(cmd).stderr, /secret read/, cmd);
  }
  assert.equal(command("cat <<'EOF'\nfoo\nEOF\ntouch apps/web/src/app.ts").status, 2);
});

test('before approval only approved command shapes can use configured pnpm tests', t => {
  const { command, put } = fixture(t);
  put('scripts/commands.env', 'TEST_CMD=pnpm --filter @example/web test\nTYPECHECK_CMD=pnpm --filter @example/web exec tsc --noEmit # guessed by setup\n');
  for (const cmd of ['pnpm --filter @example/web test', 'pnpm --filter @example/web exec tsc --noEmit', 'command npx vitest']) {
    const result = command(cmd);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(command('pnpm --filter @example/other test').status, 2);
  assert.equal(command('pnpm --filter @example/web exec tsc').status, 2);
  put('scripts/commands.env', '# guessed by setup: TEST_CMD=pnpm --filter @example/web run test\nTEST_CMD=pnpm --filter @example/web run test\nTYPECHECK_CMD=pnpm exec tsc --noEmit\n');
  assert.equal(command('pnpm --filter @example/web run test').status, 0);
  assert.equal(command('pnpm exec tsc --noEmit').status, 0);
});

test('native edits allow an owned private temporary scratch file but not outside project files', t => {
  const { dir, edit, put } = fixture(t);
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-agent-scratch-')));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const report = path.join(scratch, 'notes.md');
  assert.equal(edit(report).status, 0);
  put('apps/web/src/app.ts', 'export const x = 1;\n');
  fs.symlinkSync(path.join(dir, 'apps/web/src/app.ts'), path.join(scratch, 'project-link.md'));
  assert.equal(edit(path.join(scratch, 'project-link.md')).status, 2);
  assert.equal(edit(path.join(scratch, '.env')).status, 2);
  put('.sdk/phase', 'ask\n');
  assert.equal(edit(report).status, 2);
});
