import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MODULES } from '../src/modules.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-mod-bin-'));
for (const name of ['claude', 'codex', 'kiro', 'cursor', 'gh', 'jq', 'gitleaks', 'lefthook']) {
  fs.writeFileSync(path.join(stubDir, name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
}

function run(dir, args) {
  return spawnSync(process.execPath, [bin, ...args, '--dir', dir], {
    encoding: 'utf8',
    env: { ...process.env, SDK_SKIP_GH: '1', PATH: `${stubDir}:${process.env.PATH}` },
  });
}

function sdk(dir, args) {
  const result = run(dir, args);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-mod-'));
  spawnSync('git', ['init', '-q', dir]);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"web","dependencies":{"react":"18.0.0"}}\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}\n');
  return dir;
}

const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const MODULE_FILES = ['.mcp.json', '.devcontainer/devcontainer.json', '.devcontainer/init-firewall.sh', '.devcontainer/firewall-allow.txt'];

function checkLine(dir, id) {
  return run(dir, ['check']).stdout.split('\n').find((line) => line.split(' ')[1] === id) || '';
}

test('default setup writes no MCP and no devcontainer files, and check and doctor report n/a', () => {
  const dir = project();
  const out = sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  for (const rel of MODULE_FILES) assert.equal(exists(dir, rel), false, rel);
  assert.equal(exists(dir, '.devcontainer'), false);
  assert.doesNotMatch(read(dir, '.claude/settings.json'), /mcp/i);
  assert.match(read(dir, 'specs-driven/config.yaml'), /^components:\n(?!  - )/m);
  assert.match(out, /firewall: n\/a \(devcontainer off\)/);
  assert.match(out, /ssh-agent: n\/a/);
  for (const id of ['mcp', 'devcontainer', 'firewall', 'ssh-agent']) assert.match(checkLine(dir, id), /^PASS .*n\/a/, id);
});

test('add, remove, add again round-trips cleanly for every module', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  const baseline = read(dir, 'AGENTS.md');
  sdk(dir, ['add', 'mcp', 'devcontainer']);
  for (const rel of MODULE_FILES) assert.ok(exists(dir, rel), rel);
  const first = Object.fromEntries(MODULE_FILES.map((rel) => [rel, read(dir, rel)]));
  assert.match(checkLine(dir, 'devcontainer'), /^PASS/);
  assert.match(sdk(dir, ['modules']), /\[on\]\s+mcp[\s\S]*\[on\]\s+devcontainer/);

  // A plain re-run keeps the added modules.
  sdk(dir, ['setup', '--yes']);
  for (const rel of MODULE_FILES) assert.ok(exists(dir, rel), `setup kept ${rel}`);

  const removed = sdk(dir, ['remove', 'mcp', 'devcontainer']);
  assert.match(removed, /4 removed/);
  for (const rel of MODULE_FILES) assert.equal(exists(dir, rel), false, rel);
  assert.equal(exists(dir, '.devcontainer'), false);
  assert.match(sdk(dir, ['modules']), /\[off\]\s+mcp[\s\S]*\[off\]\s+devcontainer/);

  sdk(dir, ['add', 'mcp', 'devcontainer']);
  for (const rel of MODULE_FILES) assert.equal(read(dir, rel), first[rel], `same content after re-add: ${rel}`);
  assert.equal(read(dir, 'AGENTS.md'), baseline);
  const manifest = JSON.parse(read(dir, 'specs-driven/manifest.json'));
  for (const rel of MODULE_FILES) assert.ok(manifest.files[rel], rel);
});

test('remove keeps an edited module file and says so', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--mcp', 'db', '--devcontainer']);
  fs.writeFileSync(path.join(dir, '.mcp.json'), '{"mcpServers":{"mine":{"command":"x"}}}\n');
  const out = sdk(dir, ['remove', 'mcp']);
  assert.match(out, /kept \.mcp\.json/);
  assert.match(read(dir, '.mcp.json'), /mine/);
  assert.ok(exists(dir, '.devcontainer/devcontainer.json'), 'other modules stay');
});

test('flags: --mcp none and --no-devcontainer prune what an older install wrote', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude,cursor', '--platform', 'frontend', '--with', 'mcp,devcontainer']);
  assert.ok(exists(dir, '.cursor/mcp.json'));
  // An install from before modules existed has no components list: both are off on the next run.
  const config = path.join(dir, 'specs-driven/config.yaml');
  fs.writeFileSync(config, read(dir, 'specs-driven/config.yaml').replace(/components:\n(  - .*\n)*/, ''));
  const out = sdk(dir, ['setup', '--yes']);
  assert.match(out, /\d+ removed/);
  for (const rel of [...MODULE_FILES, '.cursor/mcp.json']) assert.equal(exists(dir, rel), false, rel);
  sdk(dir, ['setup', '--yes', '--mcp', 'db']);
  assert.ok(exists(dir, '.mcp.json'));
  sdk(dir, ['setup', '--yes', '--mcp', 'none', '--no-devcontainer']);
  assert.equal(exists(dir, '.mcp.json'), false);
});

test('unknown modules and conflicting flags are usage errors', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  assert.equal(run(dir, ['add', 'nope']).status, 2);
  assert.equal(run(dir, ['setup', '--yes', '--mcp', 'maybe']).status, 2);
  assert.equal(run(dir, ['setup', '--yes', '--devcontainer', '--no-devcontainer']).status, 2);
});

test('every registry entry has the fields setup, check and docs rely on', () => {
  for (const entry of MODULES) {
    for (const key of ['id', 'label', 'description', 'touches', 'files', 'check', 'offCheckIds']) assert.ok(entry[key], `${entry.id}.${key}`);
  }
  assert.match(read(root, 'CONTRIBUTING.md'), /src\/modules\.js/);
});
