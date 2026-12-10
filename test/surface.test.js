import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-surface-'));
for (const name of ['claude', 'codex', 'kiro', 'cursor', 'gh', 'jq', 'gitleaks', 'lefthook']) {
  const file = path.join(stubDir, name);
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, 0o755);
}

function run(args, extraEnv = {}) {
  return spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}`, ...extraEnv },
  });
}

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-surface-'));
}

test('help points at the install and slash commands, and an unknown command suggests one', () => {
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /npx @orolab\/specs-driven-kit/);
  assert.match(help.stdout, /sdk check/);
  assert.match(help.stdout, /\/sdk/);
  assert.doesNotMatch(help.stdout, /archive/);
  const unknown = run(['chck']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Did you mean: sdk check/);
});

test('setup detects the tool and stack, writes commands, and keeps edited commands', () => {
  const dir = tmp();
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint .', build: 'node build.js' }, dependencies: { react: '1', express: '1' } }),
  );
  fs.mkdirSync(path.join(dir, '.cursor'));
  const setup = run(['setup', '--yes', '--levels', '1,2,3,4,5,6,7,8', '--dir', dir]);
  assert.equal(setup.status, 0, setup.stderr);
  const config = fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8');
  assert.match(config, /tool: cursor/);
  assert.match(config, /- web/);
  assert.match(config, /- backend/);
  assert.doesNotMatch(config, /- mobile/);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/skills/add-web-page/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/skills/add-api-endpoint/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/skills/add-mobile-screen/SKILL.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/skills/fix/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/skills/pr-evidence/SKILL.md')), false);
  const env = fs.readFileSync(path.join(dir, 'scripts/commands.env'), 'utf8');
  assert.match(env, /TEST_CMD=npm test/);
  assert.match(env, /LINT_CMD=npm run lint/);
  assert.match(env, /stryker/);
  assert.match(env, /depcruise/);
  assert.match(fs.readFileSync(path.join(dir, '.cursor/commands/sdk.md'), 'utf8'), /Slash: \/sdk/);
  assert.match(fs.readFileSync(path.join(dir, '.cursor/commands/sdk/new.md'), 'utf8'), /spec-change/);
  assert.match(fs.readFileSync(path.join(dir, '.github/workflows/agent-review.yml'), 'utf8'), /CURSOR_API_KEY/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.github/workflows/agent-ready.yml'), 'utf8'), /<CURSOR_AGENT_CMD>/);
  assert.match(fs.readFileSync(path.join(dir, 'scripts/sdk'), 'utf8'), /github:orolab-studio\/specs-driven-kit#/);
  const check = run(['check', '--dir', dir]);
  assert.match(check.stdout, /WARN mutation/);
  assert.match(check.stdout, /PASS firewall\s+n\/a \(devcontainer off/);

  fs.writeFileSync(path.join(dir, '.cursor/commands/sdk/ask.md'), 'USER EDIT\n');
  assert.equal(run(['setup', '--yes', '--dir', dir]).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, '.cursor/commands/sdk/ask.md'), 'utf8'), 'USER EDIT\n');

  fs.mkdirSync(path.join(dir, 'skills/debug-fix'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills/debug-fix/SKILL.md'), '---\nname: debug-fix\n---\nold\n');
  const cleanup = run(['check', '--dir', dir]);
  assert.match(cleanup.stdout, /unused skill debug-fix/);
  const prune = run(['check', '--prune', '--dir', dir]);
  assert.equal(prune.status, 0, prune.stderr);
  assert.match(prune.stdout, /debug-fix/);
});

test('status names the next slash command', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--areas', 'backend', '--dir', dir]).status, 0);
  let status = run(['status', '--dir', dir]);
  assert.match(status.stdout, /no open change/);
  assert.match(status.stdout, /\/sdk:init/);
  fs.writeFileSync(path.join(dir, 'scripts/commands.env'), 'BUILD_CMD=make\nTEST_CMD=make test\nLINT_CMD=make lint\n');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '<!-- specs-driven-kit:managed -->\n## Commands\n');
  status = run(['status', '--dir', dir]);
  assert.match(status.stdout, /\/sdk:new/);
  assert.equal(run(['change', 'add-login', '--capability', 'login', '--dir', dir]).status, 0);
  status = run(['status', '--dir', dir]);
  assert.match(status.stdout, /add-login/);
  assert.match(status.stdout, /plan-approved/);
});

const skillDir = { claude: '.claude/skills', codex: '.agents/skills', kiro: '.kiro/skills', cursor: '.cursor/skills' };

test('each tool gets slash commands and a workflow without placeholders', () => {
  for (const tool of ['claude', 'codex', 'kiro', 'cursor']) {
    const dir = tmp();
    assert.equal(run(['init', '--yes', '--tool', tool, '--areas', 'web', '--levels', '1,2,3,4,5,6,7,8', '--dir', dir]).status, 0, tool);
    const review = fs.readFileSync(path.join(dir, '.github/workflows/agent-review.yml'), 'utf8');
    const ready = fs.readFileSync(path.join(dir, '.github/workflows/agent-ready.yml'), 'utf8');
    assert.doesNotMatch(review, /<(KIRO_CMD|CURSOR_AGENT_CMD)>/);
    assert.doesNotMatch(ready, /<(KIRO_CMD|CURSOR_AGENT_CMD)>/);
    assert.match(review, /(\.claude|\.agents|\.kiro|\.cursor)\/skills\/reviewer\/SKILL.md/);
    if (tool === 'claude') assert.match(review, /CLAUDE_CODE_OAUTH_TOKEN/);
    if (tool === 'codex') assert.match(review, /openai\/codex-action@7c536bb5d85a1862fb9196883f1e73ac7f857114/);
    if (tool === 'kiro') {
      assert.match(review, /kiro-cli chat --v3 --no-interactive/);
      assert.match(fs.readFileSync(path.join(dir, '.kiro/steering/sdk.md'), 'utf8'), /\/sdk/);
    }
    if (tool === 'cursor') assert.match(fs.readFileSync(path.join(dir, '.cursor/hooks.json'), 'utf8'), /notify\.sh agent-stop/);
    assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /add-web-page/);
    assert.equal(fs.existsSync(path.join(dir, skillDir[tool], 'add-web-page/SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(dir, 'skills')), false);
  }
});
