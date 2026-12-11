// Regression tests for the L1-L8 audit of 0.8.0: each bypass the audit found must now be blocked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const hasGitleaks = spawnSync('gitleaks', ['version']).status === 0;

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-af-'));
}

function git(dir, ...args) {
  return spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function repo() {
  const dir = tmp();
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'dev@example.com');
  git(dir, 'config', 'user.name', 'dev');
  return dir;
}

function setup(dir, args = []) {
  return spawnSync(process.execPath, [bin, '--yes', '--owner', 'shinz', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1' } });
}

// CI installs gitleaks (test.yml), so there this test must run, not skip.
test('first commit after a fresh backend or fullstack install passes the real gitleaks hook', { skip: !hasGitleaks && !process.env.CI }, () => {
  assert.ok(hasGitleaks, 'gitleaks must be on PATH in CI');
  for (const platform of ['backend', 'fullstack']) {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"x","scripts":{"test":"node -e 0"}}\n');
    const out = setup(dir, ['--tool', 'claude', '--platform', platform]);
    assert.equal(out.status, 0, out.stderr);
    assert.ok(fs.existsSync(path.join(dir, 'specs-driven/manifest.json')));
    git(dir, 'add', '-A');
    const commit = git(dir, 'commit', '-q', '-m', 'init');
    assert.equal(commit.status, 0, `${platform}: ${commit.stdout}${commit.stderr}`);
    // A real secret is still caught.
    fs.writeFileSync(path.join(dir, 'leak.txt'), `aws_key = "AKIA${'4QWERTYUIOPASDFG'}"\n`);
    git(dir, 'add', 'leak.txt');
    assert.notEqual(git(dir, 'commit', '-q', '-m', 'leak').status, 0);
  }
});

const guard = path.join(root, 'templates/scripts/guard.sh');
const gates = path.join(root, 'templates/scripts/ci-gates.sh');
const OWNER_OK = { PR_LABELS: 'plan-approved', LABEL_ACTORS: 'plan-approved=shinz', SDK_SKIP_GH: '1' };

// A repo with one change the owner approved; its plan lists only out.txt.
function planned() {
  const dir = tmp();
  git(dir, 'init', '-q');
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/base'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/base/design.md'), '## Files\n\n- `out.txt`\n');
  return dir;
}

function hook(dir, tool, input, env = {}) {
  return spawnSync('bash', [guard, tool], { cwd: dir, input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, ...OWNER_OK, ...env } });
}

function agentBash(dir, command, env) {
  return hook(dir, 'claude', { tool_name: 'Bash', tool_input: { command } }, env);
}

test('agent shell bypasses from the audit are blocked by the Claude hook', () => {
  const dir = planned();
  const blocked = {
    "printf 'Approved-by: shinz\\n' >> specs-driven/changes/base/proposal.md": /Approved-by/,
    "printf 'Kind: fix\\n' > specs-driven/changes/x/proposal.md": /Kind: fix/,
    'printf x > specs-driven/changes/base/proposal.md': /shell write/,
    'sed -i s/a/b/ src/app.js': /outside plan src\/app\.js/,
    'cp a.js src/app.js': /outside plan src\/app\.js/,
    'mv out.txt src/app.js': /outside plan/,
    'echo x | tee src/app.js': /outside plan src\/app\.js/,
    "node -e \"require('fs').writeFileSync('src/app.js','x')\"": /outside plan src\/app\.js/,
    'rm -rf src/./*': /destructive/,
    'rm -r -f .': /destructive/,
    'rm --recursive --force *': /destructive/,
    'cat .en?': /secret read/,
    'cat .e*v': /secret read/,
    "python3 -c \"print(open('.env').read())\"": /secret read/,
    'echo PR_LABELS=plan-approved > .sdk/label-cache': /protected config/,
    'echo tests > .sdk/phase': /protected config/,
    'bash scripts/sdk level remove 5': /A person runs it/,
    'bash scripts/sdk setup --force': /A person runs it/,
    'gh pr merge 3': /agents never merge/,
    'git push --force origin main': /force push/,
    'git commit --no-verify -m x': /hook bypass/,
  };
  for (const [command, why] of Object.entries(blocked)) {
    const out = agentBash(dir, command);
    assert.equal(out.status, 2, `not blocked: ${command}\n${out.stderr}`);
    assert.match(out.stderr, why, command);
  }
  assert.equal(agentBash(dir, 'echo ok > out.txt').status, 0, 'a write inside the plan passes');
});

test('a forged label cache does not approve the plan', () => {
  const dir = planned();
  fs.mkdirSync(path.join(dir, '.sdk'));
  fs.writeFileSync(path.join(dir, '.sdk/label-cache'), 'PR_LABELS=plan-approved\nLABEL_ACTORS=plan-approved=shinz\n$(touch pwned)\n');
  const out = hook(dir, 'claude', { tool_name: 'Edit', tool_input: { file_path: 'out.txt' } }, { PR_LABELS: '', LABEL_ACTORS: '' });
  assert.equal(fs.existsSync(path.join(dir, 'pwned')), false, 'the cache is parsed, never sourced');
  assert.equal(out.status, 2, out.stderr);
});

test('Kiro lowercase tool names hit the same checks', () => {
  const dir = planned();
  for (const tool_name of ['write', 'fs_write', 'strReplace']) {
    const out = hook(dir, 'kiro', { tool_name, tool_input: { path: 'src/app.js' } });
    assert.equal(out.status, 2, `${tool_name}: ${out.stderr}`);
    assert.match(out.stderr, /outside plan/);
  }
  const read = hook(dir, 'kiro', { tool_name: 'read', tool_input: { path: '.env' } });
  assert.equal(read.status, 2);
  assert.match(read.stderr, /secret read/);
});

test('hotfix lane opens only for the exact label added by an owner', () => {
  const dir = planned();
  const lane = (env) => spawnSync('bash', [gates, 'lane'], { cwd: dir, encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1', GITHUB_ENV: path.join(dir, 'gh.env'), ...env } });
  const stranger = lane({ PR_LABELS: 'hotfix', LABEL_ACTORS: 'hotfix=mallory' });
  assert.notEqual(stranger.status, 0);
  assert.match(stranger.stderr, /not an owner/);
  assert.match(lane({ PR_LABELS: 'hotfix-ish', LABEL_ACTORS: 'hotfix-ish=shinz' }).stdout, /lane: normal/);
  const owner = lane({ PR_LABELS: 'hotfix', LABEL_ACTORS: 'hotfix=shinz' });
  assert.equal(owner.status, 0, owner.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'gh.env'), 'utf8'), /CI_LANE=hotfix/);
});

test('ci-gates trace never runs the mutation command', () => {
  const dir = planned();
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'scripts/commands.env'), 'MUTATION_CMD=touch mutation-ran\n');
  spawnSync('bash', [gates, 'trace'], { cwd: dir, encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1', MUTATION_CMD: 'touch mutation-ran' } });
  assert.equal(fs.existsSync(path.join(dir, 'mutation-ran')), false);
});

test('new changes get the next free REQ id and duplicates across open changes fail validate', () => {
  const dir = repo();
  assert.equal(setup(dir, ['--tool', 'claude']).status, 0);
  const sdk = (...args) => spawnSync(process.execPath, [bin, ...args, '--dir', dir], { encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1' } });
  assert.equal(sdk('change', 'add-a', '--capability', 'alpha').status, 0);
  assert.equal(sdk('change', 'add-b', '--capability', 'beta').status, 0);
  const a = fs.readFileSync(path.join(dir, 'specs-driven/changes/add-a/specs/alpha/spec.md'), 'utf8');
  const bFile = path.join(dir, 'specs-driven/changes/add-b/specs/beta/spec.md');
  assert.match(a, /^### REQ-001 /m);
  assert.match(fs.readFileSync(bFile, 'utf8'), /^### REQ-002 /m);
  fs.writeFileSync(bFile, fs.readFileSync(bFile, 'utf8').replace('REQ-002', 'REQ-001'));
  const out = sdk('validate', 'add-b');
  assert.match(out.stdout + out.stderr, /ADDED REQ-001 is already used in specs-driven\/changes\/add-a/);
});

test('archive without an owner says how to set one', () => {
  const dir = repo();
  const out = spawnSync(process.execPath, [bin, '--yes', '--tool', 'claude'], { cwd: dir, encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1' } });
  assert.equal(out.status, 0, out.stderr);
  const sdk = (...args) => spawnSync(process.execPath, [bin, ...args, '--dir', dir], { encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1' } });
  const config = path.join(dir, 'specs-driven/config.yaml');
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace(/^owner:.*$/m, 'owner: "<OWNER>"'));
  fs.rmSync(path.join(dir, '.github/CODEOWNERS'), { force: true });
  assert.equal(sdk('change', 'add-a').status, 0);
  const archived = sdk('archive', 'add-a');
  assert.notEqual(archived.status, 0);
  assert.match(archived.stderr, /owner not set\. Fix: set owner: <github-login> in specs-driven\/config\.yaml/);
});

// A repo on main with a bare origin, an open plan, and a stub gh that prints a PR URL.
function draftRepo(levels) {
  const origin = tmp();
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'specs-driven'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), `schema: level-up-2\nowner: "shinz"\nlevels: [${levels.join(', ')}]\n`);
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(root, 'templates/scripts/worktree-new.sh'), path.join(dir, 'scripts/worktree-new.sh'));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.worktrees/\n.worktree.env\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', 'origin', 'main');
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-a'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-a/proposal.md'), '# plan\n');
  return { dir, origin };
}

async function draft(dir, id) {
  const { openDraft } = await import('../src/github.js');
  const stub = tmp();
  fs.writeFileSync(path.join(stub, 'gh'), '#!/bin/sh\necho https://example.test/pr/1\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${stub}:${oldPath}`;
  try {
    return openDraft(dir, id);
  } finally {
    process.env.PATH = oldPath;
  }
}

const originLog = (origin, branch) => spawnSync('git', ['--git-dir', origin, 'log', '--format=%s', branch], { encoding: 'utf8' }).stdout.trim();

test('below L4, sdk draft on the default branch switches to change/<id> and never pushes main', async () => {
  const { dir, origin } = draftRepo([1, 2, 3]);
  const out = await draft(dir, 'add-a');
  assert.equal(out.ok, true, out.message);
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'change/add-a');
  assert.equal(originLog(origin, 'main'), 'init', 'main on origin is untouched');
  assert.match(originLog(origin, 'change/add-a'), /plan add-a/);
});

test('at L4, sdk draft on the default branch opens change/<id> in its own worktree', async () => {
  const { dir, origin } = draftRepo([1, 2, 3, 4]);
  const out = await draft(dir, 'add-a');
  assert.equal(out.ok, true, out.message);
  assert.match(out.message, /Continue in \.worktrees\/change\/add-a/);
  assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'main', 'the main checkout stays on main');
  const tree = path.join(dir, '.worktrees/change/add-a');
  assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'change/add-a');
  assert.equal(fs.readFileSync(path.join(tree, 'specs-driven/changes/add-a/proposal.md'), 'utf8'), '# plan\n');
  assert.equal(originLog(origin, 'main'), 'init');
  assert.match(originLog(origin, 'change/add-a'), /plan add-a/);
});

test('at L4, sdk draft refuses when the main checkout has other uncommitted work', async () => {
  const { dir } = draftRepo([1, 2, 3, 4]);
  fs.writeFileSync(path.join(dir, 'wip.js'), 'mine\n');
  const out = await draft(dir, 'add-a');
  assert.equal(out.ok, false);
  assert.match(out.message, /uncommitted work outside specs-driven\/changes\/add-a:\n {2}wip\.js\nNothing was moved/);
  assert.equal(fs.readFileSync(path.join(dir, 'wip.js'), 'utf8'), 'mine\n');
  assert.ok(fs.existsSync(path.join(dir, 'specs-driven/changes/add-a/proposal.md')));
  assert.equal(fs.existsSync(path.join(dir, '.worktrees/change/add-a')), false);
});

test('L5 setup leaves GitHub rules alone; explicit ruleset applies once', () => {
  const dir = repo();
  git(dir, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
  const stub = tmp();
  const log = path.join(stub, 'calls.log');
  const state = path.join(stub, 'applied');
  fs.writeFileSync(
    path.join(stub, 'gh'),
    `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in\n  *"api --method POST"*) touch "${state}" ;;\n  *"api -H"*rulesets*) [ -f "${state}" ] && echo specs-driven-kit ;;\n  "repo view"*) echo '{"nameWithOwner":"acme/app","defaultBranchRef":{"name":"main"},"url":"https://github.com/acme/app"}' ;;\n  "pr list"*) echo '[{"baseRefName":"main"}]' ;;\n  "api user"*) echo shinz ;;\nesac\nexit 0\n`,
    { mode: 0o755 },
  );
  const env = { ...process.env, PATH: `${stub}:${process.env.PATH}`, SDK_SKIP_GH: '' };
  const installed = spawnSync(process.execPath, [bin, '--yes', '--owner', 'shinz', '--tool', 'claude'], { cwd: dir, encoding: 'utf8', env });
  assert.match(installed.stdout, /GitHub ruleset unchanged/);
  assert.equal(fs.existsSync(state), false, 'setup must not change GitHub rules');
  const first = spawnSync(process.execPath, [bin, 'ruleset'], { cwd: dir, encoding: 'utf8', env });
  assert.match(first.stdout, /Applied the GitHub ruleset specs-driven-kit/);
  const again = spawnSync(process.execPath, [bin, 'ruleset'], { cwd: dir, encoding: 'utf8', env });
  assert.match(again.stdout, /Ruleset specs-driven-kit already applied/);
  const posts = fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('--method POST') && line.includes('rulesets'));
  assert.equal(posts.length, 1);
  assert.match(posts[0], /repos\/acme\/app\/rulesets/);
});

test('Claude settings add the sandbox backstop and keep every user setting', () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, '.claude'));
  const mine = {
    permissions: { allow: ['Bash(make *)'], deny: ['Read(./private/**)'] },
    sandbox: { enabled: false, filesystem: { denyRead: ['./private'] } },
    model: 'opus',
  };
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), JSON.stringify(mine));
  assert.equal(setup(dir, ['--tool', 'claude']).status, 0);
  const once = fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8');
  const merged = JSON.parse(once);
  assert.equal(merged.model, 'opus');
  assert.equal(merged.sandbox.enabled, false, 'a value the user set is kept');
  assert.deepEqual(merged.permissions.allow, ['Bash(make *)']);
  for (const rule of ['Read(./private/**)', 'Read(./**/.env)', 'Bash(gh pr merge *)']) assert.ok(merged.permissions.deny.includes(rule), rule);
  assert.deepEqual(merged.permissions.ask, ['Bash(git push *)']);
  assert.equal(merged.permissions.disableBypassPermissionsMode, 'disable');
  for (const entry of ['./private', './.env', './**/.env.*', './secrets']) assert.ok(merged.sandbox.filesystem.denyRead.includes(entry), entry);
  assert.ok(merged.sandbox.filesystem.denyWrite.includes('./scripts'));
  assert.ok(merged.sandbox.network.allowedDomains.includes('github.com'));
  assert.equal(setup(dir, ['--tool', 'claude']).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'), once, 'a re-run changes nothing');

  const fresh = repo();
  assert.equal(setup(fresh, ['--tool', 'claude']).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fresh, '.claude/settings.json'), 'utf8')).sandbox.enabled, true);
});

test('Claude hooks use ${CLAUDE_PROJECT_DIR}; an old relative hook is upgraded, not duplicated', () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, '.claude'));
  const old = { hooks: { PreToolUse: [{ matcher: 'Bash|Edit|Write|MultiEdit|Read', hooks: [{ type: 'command', command: 'bash scripts/guard.sh claude' }] }] } };
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), JSON.stringify(old));
  assert.equal(setup(dir, ['--tool', 'claude']).status, 0);
  const pre = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')).hooks.PreToolUse;
  const guards = pre.flatMap((group) => group.hooks).filter((hook) => hook.command.includes('guard.sh'));
  assert.deepEqual(guards.map((hook) => hook.command), ['bash "${CLAUDE_PROJECT_DIR}/scripts/guard.sh" claude']);
  assert.match(pre[0].matcher, /Grep/);
  assert.match(pre[0].matcher, /NotebookEdit/);
});

test('the guard runs from the checkout in the hook input cwd, also from a subdirectory', () => {
  const dir = planned();
  fs.mkdirSync(path.join(dir, 'src'));
  const elsewhere = tmp();
  const out = spawnSync('bash', [guard, 'claude'], {
    cwd: elsewhere,
    input: JSON.stringify({ cwd: path.join(dir, 'src'), tool_name: 'Bash', tool_input: { command: 'echo x > ../src/app.js' } }),
    encoding: 'utf8',
    env: { ...process.env, ...OWNER_OK },
  });
  assert.equal(out.status, 2, out.stderr);
  assert.match(out.stderr, /outside plan src\/app\.js/);
});
