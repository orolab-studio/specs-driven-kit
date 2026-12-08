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
    `# Proposal: ${id}\n\n## Goal\n\nThêm health check.\n\n## Out of scope\n\n- Không đổi schema.\n\nApproved-by: shinz\n`,
  );
  fs.writeFileSync(
    path.join(folder, 'design.md'),
    `# Design: ${id}\n\n## Files\n\n- \`apps/api/health.js\`: thêm handler.\n\n## Interfaces\n\n- GET /health trả ok.\n\n## Verify\n\n- npm test\n\n## Risks\n\n- Route mới, không đụng auth.\n`,
  );
  fs.writeFileSync(path.join(folder, 'tasks.md'), `# Tasks: ${id}\n\n- [ ] Thêm handler và test.\n`);
  const spec = path.join(folder, 'specs', 'health', 'spec.md');
  fs.mkdirSync(path.dirname(spec), { recursive: true });
  fs.writeFileSync(
    spec,
    `# Delta: health\n\n## ADDED Requirements\n\n### REQ-001 Health check\n\nWhen a client calls GET /health, the service shall return ok.\n\n**Acceptance:**\n\n- AC-001: HTTP 200 và body có ok.\n`,
  );
}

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

  const real = run(['init', '--yes', '--tool', 'claude', '--areas', 'web', '--level', '1', '--dir', dir]);
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /<BUILD_CMD>/);
  assert.match(real.stdout, /<OWNER>/);
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false);
  assert.match(fs.readFileSync(path.join(dir, '.claude/rules/web-frontend.md'), 'utf8'), /Lỗi cần chặn/);
  assert.equal(fs.existsSync(path.join(dir, '.claude/rules/mobile.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/add-mobile-screen/SKILL.md')), false);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/spec-change/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(dir, '.claude/commands')), false);
  assert.equal(fs.existsSync(path.join(dir, '.devcontainer/devcontainer.json')), false);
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
  assert.equal(run(['init', '--yes', '--tool', 'codex', '--areas', 'web', '--level', '2', '--dir', codex]).status, 0);
  assert.equal(fs.existsSync(path.join(codex, 'apps/web/AGENTS.md')), true);
  assert.equal(fs.existsSync(path.join(codex, '.agents/skills/spec-change/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(codex, '.mcp.json')), false);
  assert.match(fs.readFileSync(path.join(codex, 'specs-driven/PLAYBOOK.md'), 'utf8'), /codex mcp/);
  assert.equal(run(['check', '--dir', codex]).status, 0);

  const kiro = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'kiro', '--areas', 'mobile', '--level', '2', '--dir', kiro]).status, 0);
  assert.match(fs.readFileSync(path.join(kiro, '.kiro/steering/product.md'), 'utf8'), /inclusion: always/);
  assert.match(fs.readFileSync(path.join(kiro, '.kiro/steering/mobile.md'), 'utf8'), /fileMatch/);
  assert.equal(fs.existsSync(path.join(kiro, '.kiro/skills/add-mobile-screen/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(kiro, '.kiro/settings/mcp.json')), true);
  assert.equal(fs.existsSync(path.join(kiro, 'CLAUDE.md')), false);

  const cursor = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'cursor', '--areas', 'db', '--level', '3', '--dir', cursor]).status, 0);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/rules/database.mdc')), true);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/skills/add-db-migration/SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(cursor, '.cursor/commands')), false);
  assert.equal(fs.existsSync(path.join(cursor, '.github/PULL_REQUEST_TEMPLATE.md')), true);
  assert.match(fs.readFileSync(path.join(cursor, '.devcontainer/devcontainer.json'), 'utf8'), /<CI_IMAGE>/);
  assert.equal(run(['check', '--dir', cursor]).status, 0);
});

test('check fails a higher bar and a leaked secret', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--level', '1', '--dir', dir]).status, 0);
  assert.equal(run(['check', '--dir', dir]).status, 0);
  const higher = run(['check', '--level', '2', '--dir', dir]);
  assert.equal(higher.status, 1);
  assert.match(higher.stdout, /MISS L2/);

  const full = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--level', '2', '--dir', full]).status, 0);
  fs.appendFileSync(path.join(full, '.devcontainer/devcontainer.json'), '\nAKIA0123456789ABCDEF\n');
  assert.equal(run(['check', '--dir', full]).status, 1);
});

test('change lifecycle, approval gate, and archive', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--level', '3', '--areas', 'backend', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  const invalid = run(['validate', 'add-health', '--dir', dir]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /placeholder/);

  writePlan(dir);
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    '# Proposal: add-health\n\n## Goal\n\nThêm health check.\n\n## Out of scope\n\n- Không đổi schema.\n\nApproved-by:\n',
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

test('level 1 can apply without Approved-by', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--level', '1', '--dir', dir]).status, 0);
  assert.equal(run(['change', 'add-health', '--capability', 'health', '--dir', dir]).status, 0);
  writePlan(dir);
  fs.writeFileSync(
    path.join(dir, 'specs-driven/changes/add-health/proposal.md'),
    '# Proposal: add-health\n\n## Goal\n\nThêm health check.\n\n## Out of scope\n\n- Không đổi schema.\n\nApproved-by:\n',
  );
  const applied = run(['apply', 'add-health', '--dir', dir]);
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(applied.stdout, /level < 3/);
});

test('level 3 rejects a plan longer than one screen', () => {
  const dir = tmp();
  assert.equal(run(['init', '--yes', '--tool', 'claude', '--level', '3', '--dir', dir]).status, 0);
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
