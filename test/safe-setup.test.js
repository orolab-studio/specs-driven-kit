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

function run(args, extra = {}) {
  return spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
    env: { ...process.env, SDK_SKIP_GH: '1', ...extra.env },
    cwd: extra.cwd,
  });
}

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-safe-'));
}

function seed(dir) {
  fs.mkdirSync(path.join(dir, '.claude/skills/my-skill'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.claude/skills/implementer'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'skills/reviewer'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/skills/my-skill/SKILL.md'), 'my skill\n');
  fs.writeFileSync(path.join(dir, '.claude/skills/implementer/SKILL.md'), 'user implementer\n');
  fs.writeFileSync(path.join(dir, 'skills/reviewer/SKILL.md'), 'user reviewer\n');
  fs.writeFileSync(path.join(dir, 'REVIEW.md'), 'USER RULE\n');
  fs.writeFileSync(
    path.join(dir, 'CLAUDE.md'),
    '# Mine\n\n<!-- specs-driven-kit:managed -->\n@AGENTS.md\n\nUSER EDIT\n',
  );
  fs.writeFileSync(
    path.join(dir, 'AGENTS.md'),
    '# Notes\n\n<!-- specs-driven-kit:managed -->\nold line\n\nKEEP THIS\n',
  );
}

function assertKept(dir, result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/skills/my-skill/SKILL.md'), 'utf8'), 'my skill\n');
  assert.equal(fs.readFileSync(path.join(dir, '.claude/skills/implementer/SKILL.md'), 'utf8'), 'user implementer\n');
  assert.equal(fs.readFileSync(path.join(dir, 'skills/reviewer/SKILL.md'), 'utf8'), 'user reviewer\n');
  assert.equal(fs.readFileSync(path.join(dir, 'REVIEW.md'), 'utf8'), 'USER RULE\n');
  assert.equal(fs.lstatSync(path.join(dir, '.claude/skills')).isSymbolicLink(), false);
  assert.match(fs.readFileSync(path.join(dir, '.claude/skills/spec-change/SKILL.md'), 'utf8'), /name: spec-change/);
  assert.match(fs.readFileSync(path.join(dir, '.claude/skills/reviewer/SKILL.md'), 'utf8'), /name: reviewer/);
  assert.match(result.stdout, /skip skills\/reviewer \(not a kit skill; left in place/);
  assert.match(result.stdout, /skip \.claude\/skills\/implementer\/SKILL\.md \(user skill kept: implementer; the kit flow will use this version\)/);
  assert.match(result.stdout, /kit flow will use this version/);
  const claude = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.match(claude, /# Mine/);
  assert.match(claude, /USER EDIT/);
  assert.match(claude, /@AGENTS.md/);
  assert.match(agents, /# Notes/);
  assert.match(agents, /KEEP THIS/);
}

test('setup keeps user skills and the instruction tail for default, --yes, and --force', () => {
  for (const args of [
    ['init', '--tool', 'claude', '--areas', 'backend'],
    ['init', '--yes', '--tool', 'claude', '--areas', 'backend'],
    ['init', '--yes', '--tool', 'claude', '--areas', 'backend', '--force'],
  ]) {
    const dir = tmp();
    seed(dir);
    assertKept(dir, run([...args, '--dir', dir]));
  }
  const dir = tmp();
  seed(dir);
  assertKept(dir, run(['init', '--tool', 'claude', '--areas', 'backend', '--dir', dir]));
  assertKept(dir, run(['init', '--yes', '--tool', 'claude', '--areas', 'backend', '--dir', dir]));
  assertKept(dir, run(['init', '--yes', '--tool', 'claude', '--areas', 'backend', '--force', '--dir', dir]));
});

test('setup writes a sample REVIEW.md only when it is missing', () => {
  const dir = tmp();
  const created = run(['init', '--yes', '--tool', 'claude', '--areas', 'backend', '--dir', dir]);
  assert.equal(created.status, 0, created.stderr);
  const sample = fs.readFileSync(path.join(dir, 'REVIEW.md'), 'utf8');
  assert.match(sample, /uncomment to enforce/);
  fs.writeFileSync(path.join(dir, 'REVIEW.md'), 'USER RULE\n');
  const again = run(['init', '--yes', '--tool', 'claude', '--areas', 'backend', '--force', '--dir', dir]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'REVIEW.md'), 'utf8'), 'USER RULE\n');
});

test('kiro pointer keeps text outside the kit block', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, '.kiro/steering'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.kiro/steering/product.md'),
    '---\ninclusion: always\n---\n<!-- specs-driven-kit:managed -->\nRead AGENTS.md. Do not copy it.\n\nKIRO NOTE\n',
  );
  const result = run(['init', '--yes', '--tool', 'kiro', '--areas', 'backend', '--force', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  const text = fs.readFileSync(path.join(dir, '.kiro/steering/product.md'), 'utf8');
  assert.match(text, /KIRO NOTE/);
  assert.match(text, /Read AGENTS.md/);
});

test('phase tests blocks source until a human tests-approved label', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/add-health'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.sdk'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'owner: "shinz"\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/proposal.md'), 'Approved-by: shinz\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/design.md'), '## Files\n\n- `src/`\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/add-health/tasks.md'), '- [ ] one\n');
  fs.writeFileSync(path.join(dir, '.sdk/phase'), 'tests\n');
  const env = { ...process.env, SDK_SKIP_GH: '1', PR_LABELS: 'plan-approved', LABEL_ACTORS: 'plan-approved=shinz' };
  const source = spawnSync('bash', [guard, 'edit', 'src/app.js'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(source.status, 1);
  assert.match(source.stderr, /tests-approved required src\/app.js/);
  const plan = spawnSync('bash', [guard, 'edit', 'specs-driven/changes/add-health/notes.md'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(plan.status, 0, plan.stderr);
  const fresh = spawnSync('bash', [guard, 'edit', 'tests/new.test.js'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(fresh.status, 0, fresh.stderr);
  const command = spawnSync('bash', [guard, 'bash', 'python -c "print(1)"'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(command.status, 1);
  assert.match(command.stderr, /tests-approved required/);
  const labeled = spawnSync('bash', [guard, 'edit', 'src/app.js'], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...env, PR_LABELS: 'plan-approved,tests-approved', LABEL_ACTORS: 'plan-approved=shinz,tests-approved=shinz' },
  });
  assert.equal(labeled.status, 0, labeled.stderr);
  const status = run(['status', '--dir', dir], { env });
  assert.match(status.stdout, /an owner adds tests-approved/);
  assert.equal(run(['phase', 'tests', '--dir', dir]).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, '.sdk/phase'), 'utf8').trim(), 'tests');
  assert.match(fs.readFileSync(path.join(root, 'templates/commands/code.md'), 'utf8'), /phase tests/);
  assert.match(fs.readFileSync(path.join(root, 'templates/skills/reviewer/SKILL.md'), 'utf8'), /REVIEW.md/);
  for (const file of ['agent-review.yml', 'agent-review-codex.yml', 'agent-review-cursor.yml', 'agent-review-kiro.yml']) {
    assert.match(fs.readFileSync(path.join(root, 'templates/github/workflows', file), 'utf8'), /REVIEW.md exists at the repo root/);
  }
});

test('re-run moves kit skills from root skills/ into the primary tool folder', () => {
  const dir = tmp();
  const kit = fs.readFileSync(path.join(root, 'templates/skills/fix/SKILL.md'), 'utf8');
  for (const name of ['fix', 'implementer', 'mine']) fs.mkdirSync(path.join(dir, 'skills', name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills/fix/SKILL.md'), kit.replace('# fix', '# fix EDITED'));
  fs.writeFileSync(path.join(dir, 'skills/implementer/SKILL.md'), fs.readFileSync(path.join(root, 'templates/skills/implementer/SKILL.md'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'skills/mine/SKILL.md'), 'mine\n');
  fs.mkdirSync(path.join(dir, '.cursor'), { recursive: true });
  fs.symlinkSync('../skills', path.join(dir, '.cursor/skills'));
  const result = run(['setup', '--yes', '--tool', 'cursor', '--platform', 'backend', '--dir', dir]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.lstatSync(path.join(dir, '.cursor/skills')).isDirectory(), true);
  assert.match(fs.readFileSync(path.join(dir, '.cursor/skills/fix/SKILL.md'), 'utf8'), /fix EDITED/);
  assert.equal(fs.existsSync(path.join(dir, '.cursor/skills/implementer/SKILL.md')), true);
  assert.equal(fs.readFileSync(path.join(dir, 'skills/mine/SKILL.md'), 'utf8'), 'mine\n');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'skills')), ['mine']);
  assert.match(result.stdout, /skills\/mine \(not a kit skill/);

  const clean = tmp();
  fs.mkdirSync(path.join(clean, 'skills/fix'), { recursive: true });
  fs.writeFileSync(path.join(clean, 'skills/fix/SKILL.md'), kit);
  assert.equal(run(['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--dir', clean]).status, 0);
  assert.equal(fs.existsSync(path.join(clean, 'skills')), false);
  assert.equal(fs.existsSync(path.join(clean, '.claude/skills/fix/SKILL.md')), true);
});
