import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));

const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-bin-'));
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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-'));
}

function fillPlaceholders(dir) {
  for (const rel of [
    'CLAUDE.md',
    'AGENTS.md',
    '.kiro/steering/product.md',
    'GOVERNANCE.md',
    'specs-driven/config.yaml',
    '.github/CODEOWNERS',
    '.devcontainer/devcontainer.json',
    'scripts/commands.env',
    '.mcp.json',
    '.kiro/settings/mcp.json',
    '.cursor/mcp.json',
  ]) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) continue;
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/<[A-Z][A-Z0-9_]*>/g, 'filled'));
  }
}

function setOwner(dir, name) {
  const file = path.join(dir, 'specs-driven/config.yaml');
  const text = fs.readFileSync(file, 'utf8').replace(/^owner:.*$/m, `owner: ${JSON.stringify(name)}`);
  fs.writeFileSync(file, text);
}

function writePlan(dir, id = 'add-health') {
  const folder = path.join(dir, 'specs-driven', 'changes', id);
  fs.writeFileSync(
    path.join(folder, 'proposal.md'),
    `# Proposal: ${id}\n\n## Goal\n\nAdd a health check.\n\n## Out of scope\n\n- Do not change the schema.\n\n## Must not change\n\n- Do not change auth.\n\nTier: full\n\nApproved-by: shinz\n`,
  );
  fs.writeFileSync(
    path.join(folder, 'design.md'),
    `# Design: ${id}\n\n## Files\n\n- \`apps/api/health.js\`: add the handler.\n\n## Interfaces\n\n- GET /health returns ok.\n\n## Verify\n\n- npm test\n\n## Risks\n\n- New route, does not touch auth.\n`,
  );
  fs.writeFileSync(path.join(folder, 'tasks.md'), `# Tasks: ${id}\n\n- [x] Add the handler and a test.\n`);
  const spec = path.join(folder, 'specs', 'health', 'spec.md');
  fs.mkdirSync(path.dirname(spec), { recursive: true });
  fs.writeFileSync(
    spec,
    `# Delta: health\n\n## ADDED Requirements\n\n### REQ-001 Health check\n\nWhen a client calls GET /health, the service shall return ok.\n\n**Acceptance:**\n\n- AC-add-health-001: HTTP 200 and the body has ok.\n`,
  );
}

test('claude init merges settings and installs core.hooksPath', () => {
  const dir = tmp();
  assert.equal(spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' }).status, 0);
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), `${JSON.stringify({ env: { FOO: 'bar' } })}\n`);
  fs.mkdirSync(path.join(dir, '.kiro/hooks'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.kiro/hooks/guard.json'),
    `${JSON.stringify({ version: 'v1', hooks: [{ name: 'other', trigger: 'Stop', action: { type: 'command', command: 'true' } }] })}\n`,
  );
  const claude = run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--dir', dir]);
  assert.equal(claude.status, 0, claude.stderr);
  assert.match(claude.stdout, /core\.hooksPath=\.githooks|Installed git hooks with lefthook/);
  const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'));
  assert.equal(settings.env.FOO, 'bar');
  const hookText = JSON.stringify(settings.hooks);
  assert.match(hookText, /CLAUDE_PROJECT_DIR}\/scripts\/guard\.sh\\" claude/);
  assert.match(hookText, /scripts\/notify\.sh/);
  if (claude.stdout.includes('core.hooksPath=.githooks')) {
    const hooksPath = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' });
    assert.equal(hooksPath.stdout.trim(), '.githooks');
  }
  assert.match(fs.readFileSync(path.join(dir, '.githooks/pre-commit'), 'utf8'), /pre-commit\.sh/);

  const kiroDir = tmp();
  assert.equal(spawnSync('git', ['init'], { cwd: kiroDir, encoding: 'utf8' }).status, 0);
  fs.mkdirSync(path.join(kiroDir, '.kiro/hooks'), { recursive: true });
  fs.writeFileSync(
    path.join(kiroDir, '.kiro/hooks/guard.json'),
    `${JSON.stringify({ version: 'v1', hooks: [{ name: 'other', trigger: 'Stop', action: { type: 'command', command: 'true' } }] })}\n`,
  );
  const kiro = run(['init', '--yes', '--tool', 'kiro', '--areas', 'web', '--dir', kiroDir]);
  assert.equal(kiro.status, 0, kiro.stderr);
  const hooks = JSON.parse(fs.readFileSync(path.join(kiroDir, '.kiro/hooks/guard.json'), 'utf8'));
  assert.ok(hooks.hooks.some((hook) => hook.name === 'other'));
  assert.ok(hooks.hooks.some((hook) => hook.name === 'specs-driven-guard' && hook.trigger === 'PreToolUse'));
  assert.ok(hooks.hooks.some((hook) => hook.name === 'specs-driven-stop' && hook.trigger === 'Stop'));
});

test('help and missing tool', () => {
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /specs-driven-kit/);
  assert.equal(run(['init', '--yes', '--tool', 'nope', '--dir', tmp()]).status, 2);
});

test('dry-run writes nothing; init prints next steps and only selected areas', () => {
  const dir = tmp();
  const dry = run(['init', '--yes', '--tool', 'claude', '--dry-run', '--verbose', '--dir', dir]);
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /would-create/);
  assert.equal(fs.existsSync(path.join(dir, 'CLAUDE.md')), false);

  const real = run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--with', 'mcp-db', '--levels', '1,2,3,4,5,6,7,8', '--dir', dir]);
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /\d+ created, \d+ merged, \d+ skipped/);
  assert.match(real.stdout, /Next: in the agent chat, type \/sdk:init/);
  assert.doesNotMatch(real.stdout, /^create /m);
  assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /## Commands/);
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /@AGENTS.md/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /## Commands/);
  assert.match(fs.readFileSync(path.join(dir, '.claude/rules/web-frontend.md'), 'utf8'), /Error this prevents/);
  assert.equal(fs.existsSync(path.join(dir, '.claude/rules/mobile.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/add-mobile-screen/SKILL.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/spec-change/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.claude/commands/sdk/new.md')), true);
  assert.match(fs.readFileSync(path.join(dir, '.claude/commands/sdk.md'), 'utf8'), /\/sdk/);
  assert.equal(fs.existsSync(path.join(dir, '.devcontainer/devcontainer.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'scripts/worktree-new.sh')), true);
  assert.equal(fs.existsSync(path.join(dir, '.github/workflows/ci.yml')), true);
  assert.equal(fs.existsSync(path.join(dir, '.github/workflows/agent-ready.yml')), true);
  const review = fs.readFileSync(path.join(dir, '.github/workflows/agent-review.yml'), 'utf8');
  assert.match(review, /claude-code-action@d305b0f28abc435c6c13fb5a49abec683fbfc74f/);
  assert.doesNotMatch(review, /claude-code-action@v1/);
  assert.match(review, /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(review, /contents: read/);
  assert.match(review, /skills\/reviewer\/SKILL.md/);
  assert.doesNotMatch(review, /\*\*\/reviewer/);
  assert.doesNotMatch(review, /ANTHROPIC_API_KEY/);
  const ready = fs.readFileSync(path.join(dir, '.github/workflows/agent-ready.yml'), 'utf8');
  assert.match(ready, /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(ready, /issues:/);
  assert.match(ready, /collaborators\//);
  assert.match(ready, /--max-budget-usd 5/);
  assert.match(ready, /MAX_RETRIES=2/);
  assert.match(ready, /push its own branch/);
  assert.doesNotMatch(ready, /<OWNER_GITHUB>/);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/write-tests/SKILL.md')), false);
  assert.match(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8'), /database-readonly/);
  assert.match(fs.readFileSync(path.join(dir, '.mcp.json'), 'utf8'), /context7/);
  assert.match(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'), /Read\(\.\/\.env/);
  assert.match(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'), /scripts\/guard.sh/);
  const rejected = run(['init', '--yes', '--tool', 'claude', '--levels', '9', '--dir', tmp()]);
  assert.equal(rejected.status, 2);
});

test('does not overwrite without --force', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  fs.appendFileSync(path.join(dir, 'CLAUDE.md'), '\nUSER EDIT\n');
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /USER EDIT/);
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--force', '--dir', dir]).status, 0);
  const claude = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  assert.match(claude, /USER EDIT/);
  assert.match(claude, /@AGENTS.md/);
});

test('adding a tool keeps the primary and links each skill to the primary folder', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--dir', dir]).status, 0);
  const added = run(['init', '--yes', '--tool', 'codex', '--dir', dir]);
  assert.equal(added.status, 0, added.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /@AGENTS.md/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /## Commands/);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8'), /- codex/);
  assert.equal(fs.lstatSync(path.join(dir, '.claude/skills')).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/skills/fix/SKILL.md'), 'utf8').includes('name: fix'), true);
  assert.equal(fs.readlinkSync(path.join(dir, '.agents/skills/fix')), '../../.claude/skills/fix');
  assert.equal(fs.existsSync(path.join(dir, '.agents/skills/fix/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.codex/hooks.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'skills')), false);
  fillPlaceholders(dir);
  const ok = run(['check', '--dir', dir]);
  assert.equal(ok.status, 0, ok.stdout);

  fs.unlinkSync(path.join(dir, '.agents/skills/spec-change'));
  fs.symlinkSync('../../elsewhere/spec-change', path.join(dir, '.agents/skills/spec-change'));
  const drift = run(['check', '--dir', dir]);
  assert.equal(drift.status, 1);
  assert.match(drift.stdout, /skill-links/);
});

test('multi-tool init writes pointers and one skill tree', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude,kiro,cursor', '--areas', 'web', '--levels', '1,2,3,4,5,6,7,8', '--dir', dir]).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), '<!-- specs-driven-kit:managed -->\n@AGENTS.md\n');
  assert.match(fs.readFileSync(path.join(dir, '.kiro/steering/product.md'), 'utf8'), /Read AGENTS.md/);
  assert.equal(fs.readlinkSync(path.join(dir, '.cursor/skills/parallel-batch')), '../../.claude/skills/parallel-batch');
  assert.equal(fs.readlinkSync(path.join(dir, '.kiro/skills/init')), '../../.claude/skills/init');
  assert.equal(fs.existsSync(path.join(dir, '.cursor/hooks.json')), true);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/parallel-batch/SKILL.md')), true);
  assert.match(fs.readFileSync(path.join(dir, '.cursor/commands/sdk/code.md'), 'utf8'), /\.claude\/skills\/test-writer\/SKILL\.md/);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8'), /tool: claude/);
  assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /add-web-page/);
});

test('codex, kiro, and cursor layouts', () => {
  const codex = tmp();
  fs.mkdirSync(path.join(codex, 'apps/web'), { recursive: true });
  assert.equal(run(['init', '--yes', '--tool', 'codex', '--areas', 'web', '--dir', codex]).status, 0);
  assert.equal(fs.existsSync(path.join(codex, 'apps/web/AGENTS.md')), true);
  assert.equal(fs.existsSync(path.join(codex, '.agents/skills/spec-change/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(codex, '.mcp.json')), false);
  assert.match(fs.readFileSync(path.join(codex, 'specs-driven/PLAYBOOK.md'), 'utf8'), /codex mcp/);
  assert.match(fs.readFileSync(path.join(codex, '.codex/hooks.json'), 'utf8'), /guard\.sh codex/);
  fillPlaceholders(codex);
  assert.equal(run(['check', '--dir', codex]).status, 0);

  const kiro = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'kiro', '--areas', 'mobile', '--mcp', 'db', '--dir', kiro]).status, 0);
  assert.match(fs.readFileSync(path.join(kiro, '.kiro/steering/product.md'), 'utf8'), /inclusion: always/);
  assert.match(fs.readFileSync(path.join(kiro, '.kiro/steering/mobile.md'), 'utf8'), /fileMatch/);
  assert.equal(fs.existsSync(path.join(kiro, '.kiro/skills/add-mobile-screen/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(kiro, '.kiro/settings/mcp.json')), true);
  assert.match(fs.readFileSync(path.join(kiro, '.kiro/hooks/guard.json'), 'utf8'), /scripts\/guard.sh/);
  assert.equal(fs.existsSync(path.join(kiro, 'CLAUDE.md')), false);

  const cursor = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'cursor', '--areas', 'db', '--devcontainer', '--dir', cursor]).status, 0);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/rules/database.mdc')), true);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/skills/add-db-migration/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/commands/sdk/check.md')), true);
  assert.equal(fs.existsSync(path.join(cursor, '.github/PULL_REQUEST_TEMPLATE.md')), true);
  assert.match(fs.readFileSync(path.join(cursor, '.devcontainer/devcontainer.json'), 'utf8'), /<CI_IMAGE>/);
  assert.equal(fs.readFileSync(path.join(cursor, '.devcontainer/devcontainer.json'), 'utf8').includes('SSH_AUTH_SOCK'), false);
  assert.match(fs.readFileSync(path.join(cursor, '.cursor/hooks.json'), 'utf8'), /guard\.sh cursor/);
  fillPlaceholders(cursor);
  assert.equal(run(['check', '--dir', cursor]).status, 0);
});

test('check lists a complete install and a leaked secret', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--devcontainer', '--dir', dir]).status, 0);
  const raw = run(['check', '--dir', dir]);
  assert.equal(raw.status, 1);
  assert.match(raw.stdout, /MISS placeholders/);
  assert.match(raw.stdout, /<CI_IMAGE>|<OWNER_GITHUB>|<BUILD_CMD>/);
  fillPlaceholders(dir);
  const ok = run(['check', '--dir', dir]);
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /RESULT missing=0/);

  fs.appendFileSync(path.join(dir, '.devcontainer/devcontainer.json'), '\nAKIA0123456789ABCDEF\n');
  assert.equal(run(['check', '--dir', dir]).status, 1);
});

test('change lifecycle, approval gate, and archive', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--areas', 'backend', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  const invalid = run(['validate', 'add-health', '--dir', dir]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /placeholder/);

  writePlan(dir);
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    '# Proposal: add-health\n\n## Goal\n\nAdd a health check.\n\n## Out of scope\n\n- Do not change the schema.\n\n## Must not change\n\n- Do not change auth.\n\nTier: full\n\nApproved-by:\n',
  );
  const blocked = run(['apply', 'add-health', '--dir', dir]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Approved-by/);

  writePlan(dir);
  setOwner(dir, 'shinz');
  assert.equal(run(['apply', 'add-health', '--dir', dir]).status, 0);
  assert.equal(run(['archive', 'add-health', '--dir', dir]).status, 0);
  const spec = fs.readFileSync(path.join(dir, 'specs-driven/specs/health/spec.md'), 'utf8');
  assert.match(spec, /REQ-001 Health check/);
  assert.match(spec, /shall return ok/);
  assert.equal(fs.existsSync(path.join(dir, 'specs-driven/changes/add-health')), false);
});

test('apply always requires Approved-by', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir);
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    '# Proposal: add-health\n\n## Goal\n\nAdd a health check.\n\n## Out of scope\n\n- Do not change the schema.\n\n## Must not change\n\n- Do not change auth.\n\nTier: full\n\nApproved-by:\n',
  );
  const applied = run(['apply', 'add-health', '--dir', dir]);
  assert.equal(applied.status, 1);
  assert.match(applied.stderr, /Approved-by/);
});

test('level 3 rejects a plan longer than one screen', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir);
  fs.appendFileSync(
    path.join(dir, 'specs-driven/changes/add-health/design.md'),
    `\n${Array.from({ length: 80 }, (_, index) => `- note ${index}`).join('\n')}\n`,
  );
  const result = run(['validate', 'add-health', '--dir', dir]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /70/);
});

test('apply rejects an approver who is not a configured human owner', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir);
  setOwner(dir, 'shinz');
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    '# Proposal: add-health\n\n## Goal\n\nAdd a health check.\n\n## Out of scope\n\n- Do not change the schema.\n\n## Must not change\n\n- Do not change auth.\n\nTier: full\n\nApproved-by: agent\n',
  );
  const agent = run(['apply', 'add-health', '--dir', dir]);
  assert.equal(agent.status, 1);
  assert.match(agent.stderr, /not a human owner/);

  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    '# Proposal: add-health\n\n## Goal\n\nAdd a health check.\n\n## Out of scope\n\n- Do not change the schema.\n\n## Must not change\n\n- Do not change auth.\n\nTier: full\n\nApproved-by: ada\n',
  );
  const stranger = run(['apply', 'add-health', '--dir', dir]);
  assert.equal(stranger.status, 1);
  assert.match(stranger.stderr, /not an owner/);

  fs.writeFileSync(path.join(dir, '.github/CODEOWNERS'), 'CLAUDE.md @ada\n');
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    '# Proposal: add-health\n\n## Goal\n\nAdd a health check.\n\n## Out of scope\n\n- Do not change the schema.\n\n## Must not change\n\n- Do not change auth.\n\nTier: full\n\nApproved-by: ada\n',
  );
  assert.equal(run(['apply', 'add-health', '--dir', dir]).status, 0);
});

test('validate --trace and untestable requirements fail', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--levels', '1,2,3,4,5,6', '--dir', dir]).status, 0);
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n');
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  const ignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
  assert.match(ignore, /\.worktrees\//);
  assert.match(ignore, /\.worktree\.env/);
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal((fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').match(/\.worktrees\//g) || []).length, 1);

  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir);
  const traced = run(['validate', 'add-health', '--trace', '--dir', dir]);
  assert.equal(traced.status, 1);
  assert.match(traced.stdout, /trace: AC-add-health-001/);
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests/health.test.js'), '// AC-add-health-001\n');
  const comment = run(['validate', 'add-health', '--trace', '--dir', dir]);
  assert.equal(comment.status, 1);
  assert.match(comment.stdout, /test name or describe/);
  fs.writeFileSync(path.join(dir, 'tests/health.test.js'), 'describe("AC-add-health-001", () => {});\n');
  assert.equal(run(['validate', 'add-health', '--trace', '--dir', dir]).status, 0);

  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/specs/health/spec.md'),
    '# Delta: health\n\n## ADDED Requirements\n\n### REQ-001 Health check\n\nThe service shall be fast and user-friendly.\n\n**Acceptance:**\n\n- AC-add-health-001: HTTP 200.\n',
  );
  const vague = run(['validate', 'add-health', '--dir', dir]);
  assert.equal(vague.status, 1);
  assert.match(vague.stdout, /no trigger/);
  assert.match(vague.stdout, /untestable/);
});

test('init appends a managed block and does not duplicate a marked PR template', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Existing notes\n');
  fs.mkdirSync(path.join(dir, '.github'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/PULL_REQUEST_TEMPLATE.md'), '<!-- specs-driven-kit:managed -->\nkeep\n');
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  const instruction = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  assert.match(instruction, /Existing notes/);
  assert.equal(instruction.match(/specs-driven-kit:managed/g).length, 1);
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8').match(/specs-driven-kit:managed/g).length, 1);
  assert.equal(fs.existsSync(path.join(dir, '.github/PULL_REQUEST_TEMPLATE/specs-driven.md')), false);

  const plain = tmp();
  fs.mkdirSync(path.join(plain, '.github'), { recursive: true });
  fs.writeFileSync(path.join(plain, '.github/PULL_REQUEST_TEMPLATE.md'), '# Local template\n');
  const pending = run(['init', '--yes', '--tool', 'claude', '--dir', plain]);
  assert.equal(pending.status, 0);
  assert.match(pending.stdout, /1 file overlap to settle \(pr-template\)/);
  assert.equal(fs.existsSync(path.join(plain, '.github/PULL_REQUEST_TEMPLATE/specs-driven.md')), false, 'pending: nothing beside yours yet');
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--decide', 'pr-template=keep-both', '--dir', plain]).status, 0);
  assert.equal(fs.existsSync(path.join(plain, '.github/PULL_REQUEST_TEMPLATE/specs-driven.md')), true);
});

test('apply infers one change and matches owners ignoring case and @', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir);
  setOwner(dir, 'Shinz');
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    '# Proposal: add-health\n\n## Goal\n\nAdd a health check.\n\n## Out of scope\n\n- Do not change the schema.\n\n## Must not change\n\n- Do not change auth.\n\nTier: full\n\nApproved-by: @shinz\n',
  );
  assert.equal(run(['apply', '--dir', dir]).status, 0);
});

test('archive refuses unchecked tasks', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir);
  setOwner(dir, 'shinz');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/tasks.md'), '# Tasks\n\n- [ ] still open\n');
  const blocked = run(['archive', 'add-health', '--dir', dir]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /unchecked/);
});

test('optional mutation placeholder does not fail check, mcp placeholders do', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--mcp', 'db', '--dir', dir]).status, 0);
  fillPlaceholders(dir);
  const envFile = path.join(dir, 'scripts/commands.env');
  fs.writeFileSync(envFile, fs.readFileSync(envFile, 'utf8').replace(/^MUTATION_CMD=.*$/m, 'MUTATION_CMD=<MUTATION_CMD>'));
  assert.equal(run(['check', '--dir', dir]).status, 0);
  fs.writeFileSync(envFile, fs.readFileSync(envFile, 'utf8').replace(/^BUILD_CMD=.*$/m, 'BUILD_CMD=<BUILD_CMD>'));
  assert.equal(run(['check', '--dir', dir]).status, 1);
  fs.writeFileSync(envFile, fs.readFileSync(envFile, 'utf8').replace(/^BUILD_CMD=.*$/m, 'BUILD_CMD=filled'));
  fs.writeFileSync(path.join(dir, '.mcp.json'), '{\n  "mcpServers": {\n    "database-readonly": { "command": "<DB_MCP_COMMAND>" }\n  }\n}\n');
  const missed = run(['check', '--dir', dir]);
  assert.equal(missed.status, 1);
  assert.match(missed.stdout, /DB_MCP_COMMAND/);
});

test('dry-run reports merge for existing Claude settings', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/settings.json'), `${JSON.stringify({ env: { FOO: 'bar' } })}\n`);
  const dry = run(['init', '--yes', '--dry-run', '--verbose', '--tool', 'claude', '--dir', dir]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^merge \.claude\/settings\.json/m);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')).env.FOO, 'bar');
});

test('init keeps a successful install when the agent CLI is missing', () => {
  const dir = tmp();
  const result = run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--dir', dir], { PATH: '/usr/bin:/bin' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(`${result.stdout}\n${result.stderr}`, /doctor: missing/);
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), true);
  const doctor = run(['doctor', '--tool', 'claude', '--dir', dir], { PATH: '/usr/bin:/bin' });
  assert.notEqual(doctor.status, 0);
});

test('an existing lefthook.yml keeps every line and pulls in the kit hooks with extends; a foreign ci.yml gets its own workflow', () => {
  const dir = tmp();
  const mine = 'pre-commit:\n  commands:\n    lint:\n      run: true\n';
  fs.writeFileSync(path.join(dir, 'lefthook.yml'), mine);
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'name: other\non: [push]\n');
  const first = run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--dir', dir]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /merge lefthook\.yml \(kept your hooks; added extends: scripts\/lefthook-sdk\.yml/);
  const text = fs.readFileSync(path.join(dir, 'lefthook.yml'), 'utf8');
  assert.ok(text.startsWith(mine), 'their content is untouched');
  assert.match(text, /extends:\n {2}- scripts\/lefthook-sdk\.yml/);
  assert.match(fs.readFileSync(path.join(dir, 'scripts/lefthook-sdk.yml'), 'utf8'), /bash scripts\/pre-commit\.sh/);
  assert.equal(fs.readFileSync(path.join(dir, '.github/workflows/ci.yml'), 'utf8'), 'name: other\non: [push]\n');
  assert.match(fs.readFileSync(path.join(dir, '.github/workflows/specs-driven-ci.yml'), 'utf8'), /ci-gates\.sh/);
  const again = run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--dir', dir]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'lefthook.yml'), 'utf8'), text, 'a re-run adds nothing');
  fillPlaceholders(dir);
  const check = run(['check', '--dir', dir]);
  assert.match(check.stdout, /PASS pre-commit/);
});

test('re-init keeps custom config modules without --force', () => {
  const dir = tmp();
  for (const rel of ['apps/web', 'packages/web']) fs.mkdirSync(path.join(dir, rel), { recursive: true });
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  const file = path.join(dir, 'specs-driven/config.yaml');
  const text = fs.readFileSync(file, 'utf8').replace('web: "apps/web"', 'web: "packages/web"');
  fs.writeFileSync(file, `${text}notes: "keep"\n`);
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  const next = fs.readFileSync(file, 'utf8');
  assert.match(next, /packages\/web/);
  assert.match(next, /notes: "keep"/);
});

test('validate rejects an ADDED requirement id that already exists', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir);
  setOwner(dir, 'shinz');
  assert.equal(run(['archive', 'add-health', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health-2', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir, 'add-health-2');
  const spec = path.join(dir, 'specs-driven/changes/add-health-2/specs/health/spec.md');
  fs.writeFileSync(
    spec,
    '# Delta: health\n\n## ADDED Requirements\n\n### REQ-001 Health check\n\nWhen a client calls GET /health, the service shall return ok.\n\n**Acceptance:**\n\n- AC-add-health-2-001: HTTP 200.\n',
  );
  const result = run(['validate', 'add-health-2', '--dir', dir]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /ADDED REQ-001 already exists/);
});
