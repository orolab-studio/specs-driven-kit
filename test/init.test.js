import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { sdkWrapper } from '../src/scaffold.js';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
const kitEnv = { ...process.env, SDK_SKIP_GH: '1', GIT_OPTIONAL_LOCKS: '0' };
const run = (dir, ...args) => spawnSync('node', [bin, ...args], { cwd: dir, env: kitEnv, encoding: 'utf8' });
const git = (dir, ...args) => spawnSync('git', args, { cwd: dir, env: kitEnv, encoding: 'utf8' });
const ok = (res) => { assert.equal(res.status, 0, res.stderr || res.stdout); return res.stdout; };
function write(dir, file, content) {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-init-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  ok(git(dir, 'init', '-q'));
  ok(git(dir, 'config', 'user.name', 'Owner'));
  ok(git(dir, 'config', 'user.email', 'owner@example.test'));
  write(dir, 'package.json', JSON.stringify({ name: 'fixture', scripts: { test: 'node --version' } }));
  write(dir, 'src/index.js', 'export const x = 1;\n');
  ok(git(dir, 'add', '.'));
  ok(git(dir, 'commit', '-qm', 'initial'));
  return dir;
}
const setup = (dir, levels = '5') => ok(run(dir, 'setup', '--tool', 'claude', '--platform', 'frontend', '--levels', levels, '--owner', 'owner', '--json'));

test('init: bounded setup applies a recorded decision without setup, writes, or changes to the index elsewhere', (t) => {
  const dir = repo(t);
  write(dir, 'AGENTS.md', '# Human conventions\nKeep these.\n');
  write(dir, 'pull_request_template.md', '# Human template\n');
  setup(dir);
  write(dir, 'src/index.js', 'export const x = 2;\n');
  ok(git(dir, 'add', 'src/index.js'));
  const before = fs.readFileSync(path.join(dir, '.git/index'));
  assert.notEqual(run(dir, 'init', '--apply').status, 0);
  ok(run(dir, 'phase', 'init'));
  assert.match(ok(run(dir, 'init', '--plan')), /Decision required: pr-template/);
  assert.notEqual(run(dir, 'init', '--apply').status, 0);
  ok(run(dir, 'decide', 'pr-template=keep-theirs'));
  assert.match(ok(run(dir, 'init', '--apply')), /would-merge pull_request_template.md/);
  assert.match(fs.readFileSync(path.join(dir, 'pull_request_template.md'), 'utf8'), /Human template[\s\S]*evidence/i);
  assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /^# Human conventions\nKeep these\./);
  assert.equal(fs.readFileSync(path.join(dir, 'src/index.js'), 'utf8'), 'export const x = 2;\n');
  assert.deepEqual(fs.readFileSync(path.join(dir, '.git/index')), before);
  assert.equal(git(dir, 'config', '--get', 'core.hooksPath').stdout.trim(), '.githooks');
});

test('init: verifies through the gate before filling and does not run unrelated commands', (t) => {
  const dir = repo(t);
  setup(dir, '3');
  ok(run(dir, 'phase', 'init'));
  const file = path.join(dir, 'scripts/commands.env');
  const before = fs.readFileSync(file, 'utf8');
  assert.match(ok(run(dir, 'init', '--verify', 'TEST_CMD=npm test')), /Verified TEST_CMD/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.match(run(dir, 'init', '--verify', 'TEST_CMD=npm test; npm run build').stderr, /Unsupported/);
  assert.notEqual(run(dir, 'init', '--verify', 'FORMAT_CMD=npm run format').status, 0);
});

test('init: owner-approved L6-8 readiness reduction previews removals and preserves edits', (t) => {
  const dir = repo(t);
  setup(dir, '8');
  ok(run(dir, 'phase', 'init'));
  const agentPrompt = 'specs-driven/agent-prompt.md';
  fs.appendFileSync(path.join(dir, agentPrompt), '\ncustom\n');
  const preview = ok(run(dir, 'init', '--plan'));
  assert.match(preview, /no MUTATION_CMD/);
  assert.match(preview, /remove .github\/workflows\/agent-ready.yml/);
  assert.match(preview, /keep edited specs-driven\/agent-prompt.md/);
  assert.match(ok(run(dir, 'init', '--approve-levels', '5')), /Owner approval recorded/);
  assert.match(ok(run(dir, 'init', '--apply')), /removed [1-9]/);
  assert.equal(fs.existsSync(path.join(dir, '.github/workflows/agent-ready.yml')), false);
  assert.match(fs.readFileSync(path.join(dir, agentPrompt), 'utf8'), /custom/);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8'), /levels: \[1, 2, 3, 4, 5\]/);
});

test('init: reports deleted command references without treating prose matches as commands', (t) => {
  const dir = repo(t);
  write(dir, '.claude/commands/execute-plan.md', '# legacy');
  write(dir, 'docs/manual.md', 'Use `/execute-plan` and do not alter /execute-planner.');
  write(dir, 'apps/web/docs.md', 'Use `/execute-plan`.');
  ok(git(dir, 'add', '.'));
  ok(git(dir, 'commit', '-qm', 'legacy tooling'));
  setup(dir);
  fs.unlinkSync(path.join(dir, '.claude/commands/execute-plan.md'));
  const plan = ok(run(dir, 'init', '--plan'));
  assert.match(plan, /stale reference: docs\/manual.md: \/execute-plan/);
  assert.doesNotMatch(plan, /apps\/web\/docs/);
  assert.match(fs.readFileSync(path.join(dir, 'docs/manual.md'), 'utf8'), /execute-planner/);
});

test('init: finish keeps a failed check open and closes only on green without unstaging', (t) => {
  const dir = repo(t);
  setup(dir, '1');
  ok(run(dir, 'phase', 'init'));
  const guard = path.join(dir, 'GOVERNANCE.md');
  const original = fs.readFileSync(guard);
  fs.writeFileSync(guard, 'incomplete');
  assert.notEqual(run(dir, 'init', '--finish').status, 0);
  assert.equal(fs.readFileSync(path.join(dir, '.sdk/phase'), 'utf8'), 'init\n');
  fs.writeFileSync(guard, original);
  // A real setup can leave commands intentionally unavailable. Record verified
  // fixture commands and normalize the AGENTS block rather than assume defaults.
  for (const pair of ['BUILD_CMD=npm test', 'TEST_CMD=npm test', 'LINT_CMD=npm test']) ok(run(dir, 'fill', pair));
  ok(run(dir, 'init', '--apply'));
  ok(git(dir, 'add', 'AGENTS.md'));
  const before = fs.readFileSync(path.join(dir, '.git/index'));
  assert.match(ok(run(dir, 'init', '--finish')), /RESULT missing=0[\s\S]*Next: \/sdk:new/);
  assert.equal(fs.existsSync(path.join(dir, '.sdk/phase')), false);
  assert.deepEqual(fs.readFileSync(path.join(dir, '.git/index')), before);
});

test('scripts/sdk uses the repository npm cache even launched from a subdirectory', (t) => {
  const dir = repo(t);
  write(dir, 'scripts/sdk', sdkWrapper('a'.repeat(40)));
  write(dir, 'mock/npx', '#!/bin/bash\nprintf "%s\\n" "$npm_config_cache"\n');
  fs.chmodSync(path.join(dir, 'mock/npx'), 0o755);
  const env = { ...kitEnv, PATH: path.join(dir, 'mock') + path.delimiter + process.env.PATH };
  const res = spawnSync('bash', ['../scripts/sdk', '--version'], { cwd: path.join(dir, 'src'), env, encoding: 'utf8' });
  assert.equal(ok(res).trim(), path.join(fs.realpathSync(dir), '.npm-cache'));
});

test('init: review baseline counts source rules, ignores generated files, and does not print source', (t) => {
  const dir = repo(t);
  write(dir, 'src/feature.ts', 'export const feature: any = "#445566"; // eslint-disable-line some-rule\n');
  write(dir, 'apps/web/dist/generated.ts', 'const ignored: any = "#445566";\n');
  write(dir, '.worktrees/session/src/foo.ts', 'const ignored: any = "#445566";\n');
  const result = ok(run(dir, 'init', '--review'));
  assert.match(result, /2 source\/style files read \(1 TypeScript, 0 skipped\)/);
  assert.match(result, /1 explicit-any candidates; 1 eslint-disable mentions/);
  assert.match(result, /1 hex color candidates/);
  assert.doesNotMatch(result, /445566|some-rule/);
});
