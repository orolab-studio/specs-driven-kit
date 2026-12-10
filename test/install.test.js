import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initialState, reduce, render, tokenize, values } from '../src/select.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const guard = path.join(root, 'templates/scripts/guard.sh');
const env = { ...process.env, SDK_SKIP_GH: '1' };

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-install-'));
}

function run(args, cwd) {
  return spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env, cwd });
}

const options = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B' },
  { value: 'c', label: 'C' },
];

test('multi-select state: move, toggle, require one, confirm, abort', () => {
  let state = initialState(options, ['a']);
  state = reduce(state, 'up');
  assert.equal(state.cursor, 2);
  state = reduce(state, 'space');
  assert.deepEqual(values(state), ['a', 'c']);
  state = reduce(reduce(state, 'down'), 'space');
  assert.deepEqual(values(state), ['c']);
  state = reduce(reduce(state, 'up'), 'space');
  assert.deepEqual(values(state), []);
  state = reduce(state, 'enter');
  assert.equal(state.done, false);
  assert.match(render('Tool', state).join('\n'), /Select at least one/);
  state = reduce(reduce(state, 'space'), 'enter');
  assert.equal(state.done, true);
  assert.equal(reduce(initialState(options, []), 'abort').aborted, true);
  assert.deepEqual(tokenize('\u001b[A\u001b[B \r\u0003x'), ['up', 'down', 'space', 'enter', 'abort']);
});

function pty(dir, chunks, args = []) {
  return new Promise((resolve) => {
    const command = [process.execPath, bin, ...args].map((part) => JSON.stringify(part)).join(' ');
    const child = spawn('script', ['-qfec', command, '/dev/null'], { cwd: dir, env });
    let out = '';
    child.stdout.on('data', (data) => {
      out += data;
    });
    let delay = 600;
    for (const chunk of chunks) {
      setTimeout(() => child.stdin.write(chunk), delay);
      delay += 400;
    }
    setTimeout(() => child.stdin.end(), delay + 4000);
    child.on('close', (code) => resolve({ code, out }));
  });
}

const hasScript = spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;

test('install screen: tool, platform and optional-module selects on a TTY, detected tool preselected, modules off', { skip: !hasScript }, async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.cursor'));
  const { out } = await pty(dir, ['\r', '\u001b[B\u001b[B\u001b[B ', '\r', '\r', '\r']);
  assert.match(out, /\? Tool/);
  assert.match(out, /◉ Cursor/);
  assert.match(out, /◯ Claude Code/);
  assert.match(out, /\? Platform/);
  assert.match(out, /✔ Platform: Fullstack web, Mobile/);
  assert.match(out, /\? Optional modules \(none by default\)/);
  assert.match(out, /◯ MCP: read-only database server/);
  assert.match(out, /✔ Optional modules \(none by default\): none/);
  assert.match(out, /\? Levels \(L1 is always on\)/);
  assert.match(out, /◉ L5 Tests \(TDD\) \(needs L3\)/, 'new installs default to L1-L5');
  assert.match(out, /◯ L6 Mutation and boundaries/);
  assert.match(out, /✔ Levels \(L1 is always on\): L1 Spec, L2 Sandbox, L3 Guard, L4 Worktrees, L5 Tests \(TDD\)/);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/mcp.json')), false);
  assert.equal(fs.existsSync(path.join(dir, '.devcontainer')), false);
  assert.match(out, /Next: in the agent chat, type \/sdk:init/);
  const config = fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8');
  assert.match(config, /tool: cursor/);
  assert.match(config, /- fullstack\n {2}- mobile/);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/rules/mobile.mdc')), true);
});

test('re-run on a TTY asks the modules question again with the saved modules preselected', { skip: !hasScript }, async () => {
  const dir = tmp();
  assert.equal(run(['--tool', 'claude', '--platform', 'frontend', '--devcontainer', '--levels', '1,3,6,8', '--dir', dir]).status, 0);
  const { out } = await pty(dir, ['\r', '\r', '\r', '\r']);
  assert.match(out, /◉ L6 Mutation and boundaries/, 'saved selection preselected');
  assert.match(out, /◯ L5 Tests/);
  assert.match(out, /Levels: L1 L3 L6 L8/);
  assert.match(out, /specs-driven-kit \d+\.\d+\.\d+ setup/);
  assert.match(out, /\? Optional modules \(none by default\)/);
  assert.match(out, /◯ MCP: read-only database server/);
  assert.match(out, /◉ Devcontainer/);
  assert.match(out, /✔ Optional modules \(none by default\): Devcontainer/);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8'), /components:\n {2}- devcontainer/);
});

test('--tool and --platform on a TTY still ask the modules question', { skip: !hasScript }, async () => {
  const dir = tmp();
  const { out } = await pty(dir, ['\r', '\r'], ['--tool', 'claude', '--platform', 'frontend']);
  assert.doesNotMatch(out, /\? Tool|\? Platform/);
  assert.match(out, /\? Optional modules \(none by default\)/);
  assert.match(out, /◯ Devcontainer/);
  assert.match(out, /Next: in the agent chat/);
  const flagged = await pty(tmp(), [], ['--tool', 'claude', '--platform', 'frontend', '--mcp', 'db', '--levels', '1,3']);
  assert.doesNotMatch(flagged.out, /\? Optional modules/, 'a module flag answers the question');
});

test('Ctrl+C at the select writes nothing', { skip: !hasScript }, async () => {
  const dir = tmp();
  const { out } = await pty(dir, ['\u0003']);
  assert.match(out, /Aborted. Nothing was written/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('non-TTY flags pick tools and platforms; saved choices are reused', () => {
  const dir = tmp();
  const first = run(['--tool', 'claude,cursor', '--platform', 'frontend,mobile', '--dir', dir]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.existsSync(path.join(dir, '.claude/rules/web-frontend.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.claude/rules/mobile.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.claude/rules/backend-api.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/add-api-endpoint')), false);
  assert.equal(fs.readlinkSync(path.join(dir, '.cursor/skills/add-mobile-screen')), '../../.claude/skills/add-mobile-screen');
  const again = run(['--dir', dir]);
  assert.equal(again.status, 0, again.stderr);
  const config = fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8');
  assert.match(config, /platforms:\n {2}- frontend\n {2}- mobile/);
  assert.match(config, /tools:\n {2}- claude\n {2}- cursor/);
  assert.equal(run(['--platform', 'desktop', '--dir', dir]).status, 2);
});

test('fill writes blanks only and rejects owner keys', () => {
  const dir = tmp();
  assert.equal(run(['--tool', 'claude', '--platform', 'backend', '--dir', dir]).status, 0);
  fs.writeFileSync(path.join(dir, 'scripts/commands.env'), 'LINT_CMD=<LINT_CMD>\nTEST_CMD=make test\nBUILD_CMD=\n');
  const result = run(['fill', 'LINT_CMD=ruff check .', 'TEST_CMD=pytest', 'BUILD_CMD=make', 'modules.backend=server', 'owner=me', 'OWNER_GITHUB=me', 'NOPE=1', '--dir', dir]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /filled LINT_CMD/);
  assert.match(result.stdout, /kept TEST_CMD \(already set: make test\)/);
  assert.match(result.stdout, /filled BUILD_CMD/);
  assert.match(result.stdout, /filled modules.backend/);
  assert.match(result.stdout, /rejected owner: a human sets the owner/);
  assert.match(result.stdout, /rejected OWNER_GITHUB/);
  assert.match(result.stdout, /rejected NOPE: unknown key/);
  assert.equal(fs.readFileSync(path.join(dir, 'scripts/commands.env'), 'utf8'), 'LINT_CMD=ruff check .\nTEST_CMD=make test\nBUILD_CMD=make\n');
  const config = fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8');
  assert.match(config, /backend: "server"/);
  assert.doesNotMatch(config, /owner: "me"/);
  assert.match(fs.readFileSync(path.join(dir, '.claude/rules/backend-api.md'), 'utf8'), /server\/\*\*/);
  assert.match(run(['fill', 'modules.backend=other', '--dir', dir]).stdout, /kept modules.backend/);
});

test('guard allows the fill command even with an unapproved change', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-x/proposal.md'), '## Goal\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-x/design.md'), '## Files\n');
  const ok = spawnSync('bash', [guard, 'bash', 'bash scripts/sdk fill TEST_CMD="npm test" modules.web=src'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(ok.status, 0, ok.stderr);
  const blocked = spawnSync('bash', [guard, 'bash', 'sed -i s/a/b/ scripts/commands.env'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(blocked.status, 1);
});
