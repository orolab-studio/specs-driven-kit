import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-fastfix-stubs-'));
for (const name of ['claude', 'gh', 'gitleaks', 'lefthook']) {
  const file = path.join(stubDir, name);
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, 0o755);
}
const env = { ...process.env, PATH: `${stubDir}:${process.env.PATH}`, SDK_SKIP_GH: '1', PR_LABELS: '', LABEL_ACTORS: '', GH_TOKEN: '', SPEC_CHANGE: '', SDK_PHASE: '' };

function sdk(dir, args) {
  return spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', env });
}

function git(dir, args) {
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function guard(dir, args, extra = {}, input) {
  return spawnSync('bash', ['scripts/guard.sh', ...args], { cwd: dir, encoding: 'utf8', input, env: { ...env, ...extra } });
}

function agentEdit(dir, file, text = 'x', extra = {}) {
  return guard(dir, ['claude'], extra, JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file, old_string: 'a', new_string: text } }));
}

// A repo with the kit set up, an owner, a source file, and one open fix change made by `sdk fix`.
function withFix() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-fastfix-'));
  git(dir, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app"}\n');
  const setup = sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'backend', '--levels', '1,2,3,4,5,6,7']);
  assert.equal(setup.status, 0, setup.stderr);
  const config = path.join(dir, 'specs-driven/config.yaml');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace(/^owner:.*$/m, 'owner: "shinz"'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/login.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(dir, 'src/session.js'), 'export const b = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const fix = sdk(dir, ['fix', 'login crashes after password reset']);
  assert.equal(fix.status, 0, fix.stderr);
  const id = fix.stdout.match(/created (\S+)/)[1];
  return { dir, id, folder: path.join(dir, 'specs-driven/changes', id) };
}

const approved = { PR_LABELS: 'plan-approved', LABEL_ACTORS: 'plan-approved=shinz' };

test('sdk fix marks its change Kind: fix and the guard lets it edit src/ without plan-approved', () => {
  const { dir, id, folder } = withFix();
  const proposal = fs.readFileSync(path.join(folder, 'proposal.md'), 'utf8');
  assert.match(proposal, /^Kind: fix$/m);
  assert.match(proposal, /^Tier: tier-0$/m);

  const edit = guard(dir, ['edit', 'src/login.js']);
  assert.equal(edit.status, 0, edit.stderr);
  const agent = agentEdit(dir, 'src/session.js');
  assert.equal(agent.status, 0, agent.stderr);
  // The guard records each touched file in design.md instead of blocking it as outside the plan.
  const design = fs.readFileSync(path.join(folder, 'design.md'), 'utf8');
  assert.match(design, /- `src\/login\.js`: touched by the fix/);
  assert.match(design, /- `src\/session\.js`: touched by the fix/);
  assert.doesNotMatch(design, /Add each file you change here/);
  assert.ok(design.indexOf('src/session.js') < design.indexOf('## Interfaces'));
  assert.equal(guard(dir, ['edit', 'src/login.js']).status, 0);
  assert.equal(fs.readFileSync(path.join(folder, 'design.md'), 'utf8').match(/src\/login\.js/g).length, 1);

  const cmd = guard(dir, ['claude'], {}, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm install left-pad' } }));
  assert.equal(cmd.status, 0, cmd.stderr);
  const newTest = guard(dir, ['edit', 'test/login.test.js']);
  assert.equal(newTest.status, 0, newTest.stderr);

  // The other gates still apply to a fix: tests phase, ask phase, existing tests, secrets, migrations.
  const testsPhase = guard(dir, ['edit', 'src/login.js'], { SDK_PHASE: 'tests' });
  assert.equal(testsPhase.status, 1);
  assert.match(testsPhase.stderr, /tests-approved required/);
  assert.equal(guard(dir, ['edit', 'src/login.js'], { SDK_PHASE: 'tests', PR_LABELS: 'tests-approved', LABEL_ACTORS: 'tests-approved=shinz' }).status, 0);
  assert.match(guard(dir, ['edit', 'src/login.js'], { SDK_PHASE: 'ask' }).stderr, /read-only/);
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'test/login.test.js'), 'old\n');
  assert.match(guard(dir, ['edit', 'test/login.test.js']).stderr, /test edit/);
  assert.match(guard(dir, ['edit', '.env']).stderr, /secret read/);
  assert.match(guard(dir, ['edit', 'db/migrations/002.sql']).stderr, /migration edit/);

  const status = sdk(dir, ['status']);
  assert.doesNotMatch(status.stdout, /stage=waiting|plan-approved/);
  const apply = sdk(dir, ['apply', id]);
  assert.equal(apply.status, 0, apply.stderr || apply.stdout);
});

test('a fix with a spec delta, tasks, a quick/full tier, or higher risk still waits for plan-approved', () => {
  const variants = {
    delta: (folder) => {
      fs.mkdirSync(path.join(folder, 'specs/auth'), { recursive: true });
      fs.writeFileSync(path.join(folder, 'specs/auth/spec.md'), '## MODIFIED Requirements\n');
    },
    tasks: (folder) => fs.writeFileSync(path.join(folder, 'tasks.md'), '- [ ] do it\n'),
    quick: (folder) => edit(folder, /^Tier:.*$/m, 'Tier: quick'),
    full: (folder) => edit(folder, /^Tier:.*$/m, 'Tier: full'),
    risk: (folder) => edit(folder, /^Risk:.*$/m, 'Risk: med'),
    notFix: (folder) => edit(folder, /^Kind:.*$/m, 'Kind: feature'),
    noKind: (folder) => edit(folder, /^Kind:.*\n/m, ''),
  };
  function edit(folder, pattern, value) {
    const file = path.join(folder, 'proposal.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(pattern, value));
  }
  for (const [name, change] of Object.entries(variants)) {
    const { dir, id, folder } = withFix();
    change(folder);
    const blocked = guard(dir, ['edit', 'src/login.js']);
    assert.equal(blocked.status, 1, `${name}: ${blocked.stderr}`);
    assert.match(blocked.stderr, /not approved/, name);
    const agentCmd = guard(dir, ['claude'], {}, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm install left-pad' } }));
    assert.equal(agentCmd.status, 2, `${name}: ${agentCmd.stderr}`);
    if (name !== 'delta') {
      const status = sdk(dir, ['status']);
      assert.match(status.stdout, new RegExp(`${id}\\s+stage=waiting`), name);
    }
    // An owner label still opens it, as before; then the design.md file list applies.
    const owner = guard(dir, ['edit', 'src/login.js'], approved);
    assert.doesNotMatch(owner.stderr, /not approved/, name);
    assert.match(owner.stderr, /outside plan/, name);
  }
});

test('a fix that edits CI, lint config, or kit files still needs plan-approved', () => {
  const { dir } = withFix();
  for (const file of ['.github/workflows/ci.yml', '.github/actions/gitleaks/action.yml', 'eslint.config.js', '.eslintrc.json', 'tsconfig.json', 'packages/api/tsconfig.build.json', 'ruff.toml', '.gitleaks.toml', 'AGENTS.md', 'REVIEW.md', '.claude/skills/fix/SKILL.md', 'specs-driven/specs/auth/spec.md', 'specs-driven/PLAYBOOK.md']) {
    const blocked = guard(dir, ['edit', file]);
    assert.equal(blocked.status, 1, `${file}: ${blocked.stderr}`);
    assert.match(blocked.stderr, /not approved .*CI, lint, or kit files/, file);
  }
  for (const file of ['scripts/guard.sh', 'specs-driven/config.yaml', '.claude/settings.json', '.github/workflows/ci.yml']) {
    const blocked = agentEdit(dir, file);
    assert.equal(blocked.status, 2, `${file}: ${blocked.stderr}`);
    assert.match(blocked.stderr, /protected config|not approved/, file);
  }
  const owner = guard(dir, ['edit', 'eslint.config.js'], approved);
  assert.equal(owner.status, 0, owner.stderr);
});

test('an agent cannot mark a change Kind: fix by hand', () => {
  const { dir } = withFix();
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-login'), { recursive: true });
  const edit = agentEdit(dir, 'specs-driven/changes/add-login/proposal.md', 'Kind: fix\nTier: tier-0');
  assert.equal(edit.status, 2);
  assert.match(edit.stderr, /Kind: fix/);
  const shell = guard(dir, ['claude'], {}, JSON.stringify({ tool_name: 'Bash', tool_input: { command: "printf 'Kind: fix\\n' >> specs-driven/changes/add-login/proposal.md" } }));
  assert.equal(shell.status, 2);
  const patch = guard(dir, ['codex'], {}, JSON.stringify({ tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: specs-driven/changes/add-login/proposal.md\n+Kind:  fix\n*** End Patch' } }));
  assert.equal(patch.status, 2);
  const ok = agentEdit(dir, 'specs-driven/changes/add-login/proposal.md', 'Kind of a fix later');
  assert.equal(ok.status, 0, ok.stderr);
});

test('sdk fix does not list uncommitted kit files as the broken path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-fastfix-fresh-'));
  git(dir, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app"}\n');
  assert.equal(sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'backend']).status, 0);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/login.js'), 'x\n');
  const fix = sdk(dir, ['fix', 'login crashes']);
  assert.equal(fix.status, 0, fix.stderr);
  const design = fs.readFileSync(path.join(dir, 'specs-driven/changes', fix.stdout.match(/created (\S+)/)[1], 'design.md'), 'utf8');
  const files = design.split('## Interfaces')[0];
  assert.match(files, /`src\/login\.js`/);
  assert.doesNotMatch(files, /\.claude\/|scripts\/|AGENTS\.md|REVIEW\.md/);
});

test('a fix that grows past 10 files is no longer a small fix', () => {
  const { dir, folder } = withFix();
  for (let n = 0; n < 10; n += 1) assert.equal(guard(dir, ['edit', `src/f${n}.js`]).status, 0);
  const more = guard(dir, ['edit', 'src/f10.js']);
  assert.equal(more.status, 1);
  assert.match(more.stderr, /more than 10 files/);
  assert.doesNotMatch(fs.readFileSync(path.join(folder, 'design.md'), 'utf8'), /src\/f10\.js/);
});

test('CI plan and diff gates pass a tier-0 fix with no label, and fail it on CI or lint edits', () => {
  const { dir, id } = withFix();
  git(dir, ['switch', '-q', '-c', id]);
  fs.writeFileSync(path.join(dir, 'src/login.js'), 'export const a = 2;\n');
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'test/login.test.js'), "test('login after reset', () => {});\n");
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'fix']);
  const gates = (part, extra = {}) => spawnSync('bash', ['scripts/ci-gates.sh', part], { cwd: dir, encoding: 'utf8', env: { ...env, BASE_REF: 'main', ...extra } });

  const plan = gates('plan');
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, new RegExp(`${id} is a tier-0 fix; the PR review is its approval`));
  const diff = gates('diff');
  assert.equal(diff.status, 0, diff.stderr);

  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/workflows/extra.yml'), 'name: extra\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'ci']);
  const ci = gates('diff');
  assert.equal(ci.status, 1);
  assert.match(ci.stderr, /edits \.github\/workflows\/extra\.yml without plan-approved/);
  assert.equal(gates('diff', { PR_LABELS: 'plan-approved' }).status, 0);

  git(dir, ['rm', '-q', '.github/workflows/extra.yml']);
  fs.writeFileSync(path.join(dir, 'biome.json'), '{}\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'lint']);
  const lint = gates('diff');
  assert.equal(lint.status, 1);
  assert.match(lint.stderr, /biome\.json without plan-approved|lint config changed without label lint-config-approved/);
});
