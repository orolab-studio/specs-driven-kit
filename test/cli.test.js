import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));

function run(args) {
  return spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
}

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-'));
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
  fs.writeFileSync(path.join(folder, 'tasks.md'), `# Tasks: ${id}\n\n- [ ] Add the handler and a test.\n`);
  const spec = path.join(folder, 'specs', 'health', 'spec.md');
  fs.mkdirSync(path.dirname(spec), { recursive: true });
  fs.writeFileSync(
    spec,
    `# Delta: health\n\n## ADDED Requirements\n\n### REQ-001 Health check\n\nWhen a client calls GET /health, the service shall return ok.\n\n**Acceptance:**\n\n- AC-001: HTTP 200 and the body has ok.\n`,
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
  assert.match(claude.stdout, /core\.hooksPath=\.githooks/);
  const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'));
  assert.equal(settings.env.FOO, 'bar');
  const hookText = JSON.stringify(settings.hooks);
  assert.match(hookText, /scripts\/guard\.sh claude/);
  assert.match(hookText, /scripts\/notify\.sh/);
  const hooksPath = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' });
  assert.equal(hooksPath.stdout.trim(), '.githooks');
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
  assert.equal(run(['init', '--yes', '--dir', tmp()]).status, 2);
});

test('dry-run writes nothing; init prints next steps and only selected areas', () => {
  const dir = tmp();
  const dry = run(['init', '--yes', '--tool', 'claude', '--dry-run', '--dir', dir]);
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /would-create/);
  assert.equal(fs.existsSync(path.join(dir, 'CLAUDE.md')), false);

  const real = run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--dir', dir]);
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /<BUILD_CMD>/);
  assert.match(real.stdout, /<OWNER>/);
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false);
  assert.match(fs.readFileSync(path.join(dir, '.claude/rules/web-frontend.md'), 'utf8'), /Error this prevents/);
  assert.equal(fs.existsSync(path.join(dir, '.claude/rules/mobile.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/add-mobile-screen/SKILL.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/spec-change/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.claude/commands')), false);
  assert.equal(fs.existsSync(path.join(dir, '.devcontainer/devcontainer.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'scripts/worktree-new.sh')), true);
  assert.equal(fs.existsSync(path.join(dir, '.github/workflows/ci.yml')), true);
  assert.equal(fs.existsSync(path.join(dir, '.github/workflows/agent-ready.yml')), true);
  const review = fs.readFileSync(path.join(dir, '.github/workflows/agent-review.yml'), 'utf8');
  assert.match(review, /anthropics\/claude-code-action@v1/);
  assert.match(review, /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(review, /contents: read/);
  assert.match(review, /reviewer\/SKILL.md/);
  assert.doesNotMatch(review, /ANTHROPIC_API_KEY/);
  assert.match(fs.readFileSync(path.join(dir, '.github/workflows/agent-ready.yml'), 'utf8'), /CLAUDE_CODE_OAUTH_TOKEN/);
  assert.match(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'), /scripts\/guard.sh/);
  const rejected = run(['init', '--yes', '--tool', 'claude', '--level', '1', '--dir', tmp()]);
  assert.equal(rejected.status, 2);
});

test('does not overwrite without --force', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  fs.appendFileSync(path.join(dir, 'CLAUDE.md'), '\nUSER EDIT\n');
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /USER EDIT/);
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--force', '--dir', dir]).status, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /USER EDIT/);
});

test('switching tool needs --force and still leaves the old instruction', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--dir', dir]).status, 0);
  const blocked = run(['init', '--yes', '--tool', 'codex', '--dir', dir]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /--force/);
  assert.equal(run(['init', '--yes', '--force', '--tool', 'codex', '--areas', 'web', '--dir', dir]).status, 0);
  assert.equal(fs.existsSync(path.join(dir, 'CLAUDE.md')), true);
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), true);
  assert.equal(run(['check', '--dir', dir]).status, 1);
  fs.rmSync(path.join(dir, 'CLAUDE.md'));
  fs.rmSync(path.join(dir, '.claude'), { recursive: true });
  assert.equal(run(['check', '--dir', dir]).status, 0);
});

test('codex, kiro, and cursor layouts', () => {
  const codex = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'codex', '--areas', 'web', '--dir', codex]).status, 0);
  assert.equal(fs.existsSync(path.join(codex, 'apps/web/AGENTS.md')), true);
  assert.equal(fs.existsSync(path.join(codex, '.agents/skills/spec-change/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(codex, '.mcp.json')), false);
  assert.match(fs.readFileSync(path.join(codex, 'specs-driven/PLAYBOOK.md'), 'utf8'), /codex mcp/);
  assert.equal(run(['check', '--dir', codex]).status, 0);

  const kiro = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'kiro', '--areas', 'mobile', '--dir', kiro]).status, 0);
  assert.match(fs.readFileSync(path.join(kiro, '.kiro/steering/product.md'), 'utf8'), /inclusion: always/);
  assert.match(fs.readFileSync(path.join(kiro, '.kiro/steering/mobile.md'), 'utf8'), /fileMatch/);
  assert.equal(fs.existsSync(path.join(kiro, '.kiro/skills/add-mobile-screen/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(kiro, '.kiro/settings/mcp.json')), true);
  assert.match(fs.readFileSync(path.join(kiro, '.kiro/hooks/guard.json'), 'utf8'), /scripts\/guard.sh/);
  assert.equal(fs.existsSync(path.join(kiro, 'CLAUDE.md')), false);

  const cursor = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'cursor', '--areas', 'db', '--dir', cursor]).status, 0);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/rules/database.mdc')), true);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/skills/add-db-migration/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/commands')), false);
  assert.equal(fs.existsSync(path.join(cursor, '.github/PULL_REQUEST_TEMPLATE.md')), true);
  assert.match(fs.readFileSync(path.join(cursor, '.devcontainer/devcontainer.json'), 'utf8'), /<CI_IMAGE>/);
  assert.equal(run(['check', '--dir', cursor]).status, 0);
});

test('check lists a complete install and a leaked secret', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--dir', dir]).status, 0);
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
