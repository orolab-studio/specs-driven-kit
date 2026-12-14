import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');

// Stub the slow external tools setup probes (lefthook, gh, claude, ...).
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-prune-bin-'));
for (const name of ['claude', 'codex', 'kiro', 'cursor', 'gh', 'jq', 'gitleaks', 'lefthook']) {
  fs.writeFileSync(path.join(stubDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

function sdk(dir, args) {
  const result = spawnSync(process.execPath, [bin, ...args, '--dir', dir], {
    encoding: 'utf8',
    env: { ...process.env, SDK_SKIP_GH: '1', PATH: `${stubDir}:${process.env.PATH}` },
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

function project(files = { 'package.json': '{"name":"web-app","dependencies":{"react":"18.0.0"}}\n', 'package-lock.json': '{}\n' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-prune-'));
  spawnSync('git', ['init', '-q', dir]);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full).split(path.sep).join('/');
      if (entry.isDirectory()) walk(full);
      else out.push(rel);
    }
  };
  walk(dir);
  return out.sort();
}

const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');

test('Claude Code plus Frontend web installs no other tool or platform files', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  const files = listFiles(dir);
  for (const dirName of ['.cursor/', '.codex/', '.kiro/', '.agents/']) {
    assert.deepEqual(files.filter((file) => file.startsWith(dirName)), [], dirName);
  }
  assert.ok(files.includes('.claude/rules/web-frontend.md'));
  assert.ok(files.includes('.claude/skills/add-web-page/SKILL.md'));
  for (const gone of ['backend-api', 'database', 'mobile']) assert.equal(exists(dir, `.claude/rules/${gone}.md`), false);
  for (const gone of ['add-api-endpoint', 'add-db-migration', 'add-mobile-screen']) assert.equal(exists(dir, `.claude/skills/${gone}`), false);
  assert.equal(exists(dir, 'apps/api'), false);
  assert.equal(exists(dir, 'apps/mobile'), false);
  assert.equal(exists(dir, 'db'), false);
});

test('re-running with another tool and platform prunes the old ones and reports the count', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'fullstack']);
  assert.ok(exists(dir, '.claude/rules/backend-api.md'));
  assert.ok(exists(dir, '.claude/skills/add-api-endpoint/SKILL.md'));
  const out = sdk(dir, ['setup', '--yes', '--exact', '--tool', 'cursor', '--platform', 'frontend']);
  assert.match(out, /\d+ removed/);
  const files = listFiles(dir);
  assert.deepEqual(files.filter((file) => file.startsWith('.claude/')), [], 'unedited Claude files are removed');
  assert.equal(exists(dir, 'CLAUDE.md'), false);
  assert.equal(exists(dir, '.mcp.json'), false);
  assert.ok(exists(dir, '.cursor/rules/web-frontend.mdc'));
  assert.equal(exists(dir, '.cursor/rules/backend-api.mdc'), false);
  assert.ok(exists(dir, '.cursor/skills/add-web-page/SKILL.md'));
  assert.equal(exists(dir, '.cursor/skills/add-api-endpoint'), false);
  assert.match(read(dir, 'specs-driven/config.yaml'), /tool: cursor/);
  // The agent review workflow follows the primary tool.
  assert.ok(exists(dir, 'AGENTS.md'));
});

test('a modified file of an unselected tool is kept with a warning, and user files are never touched', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude,cursor', '--platform', 'frontend']);
  fs.appendFileSync(path.join(dir, '.cursor/rules/web-frontend.mdc'), '\nMy own rule.\n');
  fs.mkdirSync(path.join(dir, '.cursor/rules'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.cursor/rules/mine.mdc'), 'user rule\n');
  fs.mkdirSync(path.join(dir, '.claude/skills/my-skill'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/skills/my-skill/SKILL.md'), 'mine\n');
  const out = sdk(dir, ['setup', '--yes', '--exact', '--tool', 'claude', '--platform', 'frontend']);
  assert.match(out, /kept \.cursor\/rules\/web-frontend\.mdc/);
  assert.match(out, /1 kept/);
  assert.match(read(dir, '.cursor/rules/web-frontend.mdc'), /My own rule/);
  assert.equal(read(dir, '.cursor/rules/mine.mdc'), 'user rule\n');
  assert.equal(read(dir, '.claude/skills/my-skill/SKILL.md'), 'mine\n');
  assert.equal(exists(dir, '.cursor/mcp.json'), false);
  assert.equal(exists(dir, '.cursor/hooks.json'), false);
  assert.equal(exists(dir, '.cursor/commands'), false);
});

test('a file written by an older kit is pruned only while its hash still matches the manifest', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude,cursor', '--platform', 'frontend']);
  const manifest = JSON.parse(read(dir, 'specs-driven/manifest.json'));
  assert.ok(manifest.files['.cursor/rules/web-frontend.mdc']);
  // Older kit text that today's template no longer renders, recorded in the manifest.
  const file = path.join(dir, '.cursor/commands/sdk/ask.md');
  fs.writeFileSync(file, 'older kit text\n');
  manifest.files['.cursor/commands/sdk/ask.md'] = crypto256('older kit text\n');
  fs.writeFileSync(path.join(dir, 'specs-driven/manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, '.cursor/commands/sdk/new.md'), 'edited by user\n');
  sdk(dir, ['setup', '--yes', '--exact', '--tool', 'claude', '--platform', 'frontend']);
  assert.equal(exists(dir, '.cursor/commands/sdk/ask.md'), false);
  assert.equal(read(dir, '.cursor/commands/sdk/new.md'), 'edited by user\n');
});

function crypto256(text) {
  return spawnSync('sha256sum', { input: text, encoding: 'utf8' }).stdout.split(' ')[0];
}

test('--no-prune keeps files of unselected tools, and --dry-run lists what would go', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude,cursor', '--platform', 'fullstack']);
  const dry = sdk(dir, ['setup', '--yes', '--exact', '--tool', 'claude', '--platform', 'frontend', '--dry-run', '--verbose']);
  assert.match(dry, /would-prune \.cursor\/rules\/web-frontend\.mdc/);
  assert.ok(exists(dir, '.cursor/rules/web-frontend.mdc'));
  sdk(dir, ['setup', '--yes', '--exact', '--tool', 'claude', '--platform', 'frontend', '--no-prune']);
  assert.ok(exists(dir, '.cursor/rules/web-frontend.mdc'));
  assert.ok(exists(dir, '.claude/rules/web-frontend.md'));
});

test('a platform switch removes the unselected platform files of a selected tool', () => {
  const dir = project();
  for (const rel of ['apps/web', 'apps/api', 'db']) fs.mkdirSync(path.join(dir, rel), { recursive: true });
  sdk(dir, ['setup', '--yes', '--tool', 'codex', '--platform', 'fullstack']);
  assert.ok(exists(dir, 'apps/api/AGENTS.md'));
  sdk(dir, ['setup', '--yes', '--tool', 'codex', '--platform', 'frontend']);
  assert.equal(exists(dir, 'apps/api/AGENTS.md'), false);
  assert.equal(exists(dir, 'db/AGENTS.md'), false);
  assert.ok(exists(dir, 'apps/web/AGENTS.md'));
  assert.equal(exists(dir, '.agents/skills/add-api-endpoint'), false);
  assert.ok(exists(dir, '.agents/skills/add-web-page/SKILL.md'));
});

test('.gitignore gets the machine-local entries once, keeps user lines, and follows the tool', () => {
  const dir = project();
  fs.writeFileSync(path.join(dir, '.gitignore'), '# mine\nnode_modules\n.env\ncustom-output/\n');
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  const first = read(dir, '.gitignore');
  const lines = first.split('\n');
  for (const line of ['.worktrees/', '.worktree.env', '.env.*', '!.env.example', '.local/', '.sdk/', '.npm-cache/', '.pnpm-store/', '.claude/settings.local.json']) {
    assert.equal(lines.filter((item) => item === line).length, 1, line);
  }
  assert.equal(lines.filter((item) => item === '.env').length, 1);
  assert.ok(first.startsWith('# mine\nnode_modules\n.env\ncustom-output/\n'));
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.equal(read(dir, '.gitignore'), first);
  const other = project();
  sdk(other, ['setup', '--yes', '--tool', 'cursor', '--platform', 'frontend']);
  assert.doesNotMatch(read(other, '.gitignore'), /settings\.local\.json/);
});

test('devcontainer: image, install command, firewall hosts, and Claude Code come from the selection', () => {
  const dir = project({ 'package.json': '{"name":"web-app","dependencies":{"react":"18.0.0"}}\n', 'pnpm-lock.yaml': 'lockfileVersion: 9\n' });
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--devcontainer']);
  const dev = JSON.parse(read(dir, '.devcontainer/devcontainer.json'));
  assert.equal(dev.image, 'mcr.microsoft.com/devcontainers/javascript-node:22');
  assert.match(dev.postCreateCommand, /pnpm install/);
  assert.equal(dev.name, path.basename(dir));
  assert.ok(dev.features['ghcr.io/anthropics/devcontainer-features/claude-code:1']);
  assert.doesNotMatch(read(dir, '.devcontainer/devcontainer.json'), /<[A-Z_]+>/);
  const hosts = read(dir, '.devcontainer/firewall-allow.txt').split('\n').filter((line) => line && !line.startsWith('#'));
  assert.deepEqual(hosts.filter((host) => ['github.com', 'registry.npmjs.org', 'api.anthropic.com'].includes(host)).length, 3);
  for (const dropped of ['pypi.org', 'repo.maven.apache.org', 'crates.io', 'proxy.golang.org']) assert.ok(!hosts.includes(dropped), dropped);
  assert.match(read(dir, 'specs-driven/PLAYBOOK.md'), /devcontainers\/cli up --workspace-folder \./);
  assert.doesNotMatch(read(dir, 'specs-driven/PLAYBOOK.md'), /<CI_IMAGE>/);

  const npmProject = project();
  sdk(npmProject, ['setup', '--yes', '--tool', 'cursor', '--platform', 'frontend', '--devcontainer']);
  const npmDev = JSON.parse(read(npmProject, '.devcontainer/devcontainer.json'));
  assert.equal(npmDev.postCreateCommand, 'npm ci');
  assert.equal(npmDev.features, undefined);
  assert.ok(read(npmProject, '.devcontainer/firewall-allow.txt').includes('api2.cursor.sh'));
});

test('devcontainer: a Python project gets the Python image and registry, and unknown stacks keep placeholders for /sdk:init', () => {
  const py = project({ 'pyproject.toml': '[project]\nname = "api"\n', 'requirements.txt': 'flask\n' });
  sdk(py, ['setup', '--yes', '--tool', 'codex', '--platform', 'backend', '--devcontainer']);
  const dev = JSON.parse(read(py, '.devcontainer/devcontainer.json'));
  assert.match(dev.image, /devcontainers\/python/);
  assert.equal(dev.postCreateCommand, 'pip install -r requirements.txt');
  const hosts = read(py, '.devcontainer/firewall-allow.txt');
  assert.match(hosts, /pypi\.org/);
  assert.doesNotMatch(hosts, /registry\.npmjs\.org/);

  const empty = project({});
  sdk(empty, ['setup', '--yes', '--tool', 'codex', '--platform', 'backend', '--devcontainer']);
  assert.match(read(empty, '.devcontainer/devcontainer.json'), /<CI_IMAGE>/);
  const filled = spawnSync(process.execPath, [bin, 'fill', 'CI_IMAGE=mcr.microsoft.com/devcontainers/base:ubuntu', 'INSTALL_CMD=make setup', '--dir', empty], { encoding: 'utf8' });
  assert.equal(filled.status, 0, filled.stdout + filled.stderr);
  assert.doesNotMatch(read(empty, '.devcontainer/devcontainer.json'), /<[A-Z_]+>/);
});

test('setup fills devcontainer placeholders left by an older kit without touching other text', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--devcontainer']);
  const file = path.join(dir, '.devcontainer/devcontainer.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('mcr.microsoft.com/devcontainers/javascript-node:22', '<CI_IMAGE>'));
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--devcontainer']);
  assert.match(fs.readFileSync(file, 'utf8'), /javascript-node:22/);
});
