import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const guard = path.join(root, 'templates/scripts/guard.sh');
const gates = path.join(root, 'templates/scripts/ci-gates.sh');
const newer = path.join(root, 'templates/scripts/worktree-new.sh');

function run(args, extra = {}) {
  return spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1', ...extra.env }, cwd: extra.cwd });
}

function bash(script, args, opts = {}) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8', ...opts });
}

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-re-'));
}

test('guard rejects path traversal and symlink escapes', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts/guard.sh'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by: shinz\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/design.md'), '## Files\n\n- `src/`\n');
  spawnSync('git', ['init'], { cwd: dir });
  const hooked = (file) =>
    bash(guard, ['claude'], {
      cwd: dir,
      env: { ...process.env, SDK_SKIP_GH: '1' },
      input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: file } }),
    });
  for (const file of [
    'specs-driven/changes/../../scripts/guard.sh',
    'specs-driven/changes/../../README.md',
    'src/../scripts/guard.sh',
    'src/../.claude/settings.json',
  ]) {
    const result = hooked(file);
    assert.notEqual(result.status, 0, file);
    assert.match(result.stderr, /blocked:/, file);
  }
  fs.symlinkSync(path.join(dir, 'scripts'), path.join(dir, 'specs-driven/changes/link'));
  const linked = hooked('specs-driven/changes/link/guard.sh');
  assert.notEqual(linked.status, 0);
  assert.match(linked.stderr, /blocked:/);
});

test('bash writes are denied before approval and in ask phase', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests/a.test.js'), 'old\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/design.md'), '## Files\n\n- `src/`\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by:\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  const env = { ...process.env, SDK_SKIP_GH: '1' };
  for (const command of [
    'tee src/app.ts',
    'cp README src/app.ts',
    "sed -i 's/a/b/' src/app.ts",
    'touch src/app.ts',
    'truncate -s 0 src/app.ts',
    'mv README src/app.ts',
    'dd if=/dev/null of=src/app.ts',
    'python -c "open(\'src/app.ts\',\'w\')"',
    'cat > src/app.ts <<EOF',
  ]) {
    const result = bash(guard, ['bash', command], { cwd: dir, env });
    assert.notEqual(result.status, 0, command);
  }
  const read = bash(guard, ['bash', 'cat README'], { cwd: dir, env });
  assert.equal(read.status, 0, read.stderr);
  const testEdit = bash(guard, ['bash', 'cp other tests/a.test.js'], { cwd: dir, env });
  assert.match(testEdit.stderr, /test edit|not approved/);
  fs.mkdirSync(path.join(dir, '.sdk'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.sdk/phase'), 'ask\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by: shinz\n');
  const asked = bash(guard, ['bash', 'cp README src/app.ts'], { cwd: dir, env });
  assert.match(asked.stderr, /read-only/);
  const note = bash(guard, ['edit', 'specs-driven/changes/_scratch/notes.md'], { cwd: dir, env });
  assert.equal(note.status, 0, note.stderr);
});

test('a plan-approved label on the PR lets apply and status proceed', () => {
  const dir = tmp();
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-'));
  fs.writeFileSync(
    path.join(binDir, 'gh'),
    `#!/bin/sh
if [ "$1" = "pr" ]; then
  printf '%s\\n' '{"number":7,"labels":[{"name":"plan-approved"}]}'
  exit 0
fi
if [ "$1" = "repo" ]; then
  printf '%s\\n' 'acme/app'
  exit 0
fi
if [ "$1" = "api" ]; then
  printf '%s\\n' 'plan-approved=shinz'
  exit 0
fi
exit 1
`,
  );
  fs.chmodSync(path.join(binDir, 'gh'), 0o755);
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--areas', 'backend', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-login', '--capability', 'login', '--dir', dir]).status, 0);
  const proposal = path.join(dir, 'specs-driven/changes/add-login/proposal.md');
  fs.writeFileSync(proposal, fs.readFileSync(proposal, 'utf8').replace(/<[^>]+>/g, 'filled'));
  const design = path.join(dir, 'specs-driven/changes/add-login/design.md');
  fs.writeFileSync(design, fs.readFileSync(design, 'utf8').replace(/<[^>]+>/g, 'filled'));
  const tasks = path.join(dir, 'specs-driven/changes/add-login/tasks.md');
  fs.writeFileSync(tasks, '# Tasks\n\n- [ ] one\n');
  const spec = path.join(dir, 'specs-driven/changes/add-login/specs/login/spec.md');
  fs.writeFileSync(
    spec,
    '# Delta: login\n\n## ADDED Requirements\n\n### REQ-001 Login\n\nWhen a client calls login, the service shall return ok.\n\nFlag: none\n\n**Acceptance:**\n\n- AC-add-login-001: HTTP 200.\n',
  );
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8').replace(/^owner:.*$/m, 'owner: "shinz"'));
  const env = { PATH: `${binDir}:${process.env.PATH}`, SDK_SKIP_GH: '' };
  const applied = run(['apply', 'add-login', '--dir', dir], { env });
  assert.equal(applied.status, 0, applied.stderr);
  const status = run(['status', '--dir', dir], { env });
  assert.match(status.stdout, /\/sdk:code add-login/);
  assert.equal(run(['phase', 'ask', '--dir', dir]).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, '.sdk/phase'), 'utf8').trim(), 'ask');
});

test('owner, module dirs, commands.env, gitignore, and a pinned sdk wrapper', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/index.ts'), 'export {}\n');
  fs.writeFileSync(path.join(dir, 'pyproject.toml'), '[project]\nname = "app"\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n');
  const setup = run(['init', '--yes', '--owner', 'orolab-studio', '--tool', 'codex', '--dir', dir], {
    env: { PATH: '/usr/bin:/bin' },
  });
  assert.equal(setup.status, 0, setup.stderr);
  assert.match(fs.readFileSync(path.join(dir, '.github/CODEOWNERS'), 'utf8'), /@orolab-studio/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.github/CODEOWNERS'), 'utf8'), /<OWNER_GITHUB>/);
  assert.match(fs.readFileSync(path.join(dir, 'GOVERNANCE.md'), 'utf8'), /orolab-studio/);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/PLAYBOOK.md'), 'utf8'), /orolab-studio/);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8'), /src/);
  assert.equal(fs.existsSync(path.join(dir, 'src/AGENTS.md')), true);
  assert.equal(fs.existsSync(path.join(dir, 'apps/web/AGENTS.md')), false);
  const env = fs.readFileSync(path.join(dir, 'scripts/commands.env'), 'utf8');
  assert.doesNotMatch(env, /^LINT_CMD=ruff/m);
  assert.doesNotMatch(env, /^TYPECHECK_CMD=mypy/m);
  assert.match(env, /suggested LINT_CMD: ruff check/);
  const ignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
  for (const line of ['.env', '.env.*', '!.env.example', '.local/', '.sdk/', '.worktrees/']) {
    assert.match(ignore, new RegExp(line.replace(/[.*]/g, '\\$&')));
  }
  const wrapper = fs.readFileSync(path.join(dir, 'scripts/sdk'), 'utf8');
  assert.match(wrapper, /KIT_SHA=[0-9a-f]{7,}/);
  assert.match(wrapper, /github:orolab-studio\/specs-driven-kit#/);
  assert.match(wrapper, /Could not run specs-driven-kit/);
  assert.match(fs.readFileSync(path.join(dir, '.codex/prompts/sdk-ask.md'), 'utf8'), /\/prompts:sdk-ask/);
  assert.match(fs.readFileSync(path.join(dir, '.codex/prompts/sdk-ask.md'), 'utf8'), /~\/\.codex\/prompts/);
  assert.doesNotMatch(setup.stdout, /type \/sdk[\s\S]*type \/sdk/);
});

test('plan validation, hotfix owner, and tests frozen after approval', () => {
  const dir = tmp();
  const git = (args) =>
    spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { cwd: dir, encoding: 'utf8' });
  git(['init']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  git(['add', 'README.md']);
  git(['commit', '-m', 'init']);
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-login/specs/login'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-login/proposal.md'),
    'Risk: high\n',
  );
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-login/specs/login/spec.md'),
    '### REQ-001 Login\n\nThe service shall return ok.\n',
  );
  const bad = bash(gates, ['plan'], { cwd: dir });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /no trigger|Flag:/);
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  const denied = bash(gates, [], {
    cwd: dir,
    env: { ...process.env, CI_LANE: 'hotfix', LABEL_ACTORS: 'hotfix=ada', MUTATION_CMD: 'false' },
  });
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /hotfix label from an owner/);

  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("old")\n');
  git(['add', 'tests/old.test.js']);
  git(['commit', '-m', 'test']);
  const approved = git(['rev-parse', 'HEAD']).stdout.trim();
  fs.writeFileSync(path.join(dir, 'tests/old.test.js'), 'it("changed")\n');
  git(['add', 'tests/old.test.js']);
  git(['commit', '-m', 'edit']);
  const frozen = bash(gates, [], {
    cwd: dir,
    env: {
      ...process.env,
      BEFORE_SHA: approved,
      PR_LABELS: 'tests-approved',
      LABEL_ACTORS: 'tests-approved=shinz',
      TESTS_APPROVED_SHA: approved,
      MUTATION_CMD: '',
    },
  });
  assert.notEqual(frozen.status, 0);
  assert.match(frozen.stderr, /edited test after tests-approved/);
});

test('worktree copies local env files', () => {
  const dir = tmp();
  const git = (args) =>
    spawnSync('git', ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', ...args], { cwd: dir, encoding: 'utf8' });
  git(['init']);
  git(['config', 'user.email', 'dev@example.com']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'hi\n');
  fs.writeFileSync(path.join(dir, '.env.local'), 'LOCAL=1\n');
  fs.writeFileSync(path.join(dir, '.env.development.local'), 'DEV=1\n');
  git(['add', 'README.md']);
  git(['commit', '-m', 'init']);
  const created = bash(newer, ['feature-a'], { cwd: dir });
  assert.equal(created.status, 0, created.stderr);
  assert.equal(fs.readFileSync(path.join(dir, '.worktrees/feature-a/.env.local'), 'utf8'), 'LOCAL=1\n');
  assert.equal(fs.readFileSync(path.join(dir, '.worktrees/feature-a/.env.development.local'), 'utf8'), 'DEV=1\n');
});

test('re-setup keeps ci, config, and old skills, and semgrep is clean', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'name: other\non: [push]\n');
  fs.writeFileSync(path.join(dir, 'lefthook.yml'), 'pre-commit:\n  commands:\n    lint:\n      run: true\n');
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--dir', dir]).status, 0);
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), `${fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8')}notes: "keep"\n`);
  fs.mkdirSync(path.join(dir, 'skills/debug-fix'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills/debug-fix/SKILL.md'), '---\nname: debug-fix\n---\nold\n');
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, '.github/workflows/ci.yml'), 'utf8'), 'name: other\non: [push]\n');
  assert.match(fs.readFileSync(path.join(dir, '.github/workflows/specs-driven-ci.yml'), 'utf8'), /ci-gates\.sh plan/);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8'), /notes: "keep"/);
  assert.match(fs.readFileSync(path.join(dir, 'skills/debug-fix/SKILL.md'), 'utf8'), /old/);
  const semgrep = spawnSync('semgrep', ['--config', 'p/default', '--error', '--quiet', '--metrics=off', dir], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}` },
  });
  if (semgrep.error?.code === 'ENOENT') return;
  assert.equal(semgrep.status, 0, semgrep.stdout + semgrep.stderr);
});
