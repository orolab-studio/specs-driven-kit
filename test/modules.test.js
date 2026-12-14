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

test('L2 brings the MCP config (Context7) and the devcontainer; L1 alone has neither', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend']);
  for (const rel of MODULE_FILES) assert.ok(exists(dir, rel), rel);
  const mcp = JSON.parse(read(dir, '.mcp.json'));
  assert.deepEqual(mcp.mcpServers.context7, { type: 'http', url: 'https://mcp.context7.com/mcp' });
  assert.equal(mcp.mcpServers['database-readonly'], undefined, 'the database server is opt-in (mcp-db)');
  assert.match(sdk(dir, ['modules']), /\[on\]\s+mcp[\s\S]*part of L2/);
  const one = project();
  sdk(one, ['setup', '--yes', '--tool', 'claude', '--platform', 'frontend', '--levels', '1']);
  for (const rel of MODULE_FILES) assert.equal(exists(one, rel), false, rel);
  for (const id of ['mcp', 'devcontainer', 'firewall', 'ssh-agent']) assert.match(checkLine(one, id), /^PASS .*n\/a \(L2 is off/, id);
  const flagged = run(one, ['setup', '--yes', '--devcontainer']);
  assert.equal(flagged.status, 0, flagged.stderr);
  assert.match(read(one, 'specs-driven/config.yaml'), /^levels: \[1, 2\]$/m, 'asking for a level module turns its level on');
  assert.ok(exists(one, '.devcontainer/devcontainer.json'));
});

test('mcp-db adds the read-only database server; add, remove, and flags round-trip', () => {
  const dir = project();
  sdk(dir, ['setup', '--yes', '--tool', 'claude,cursor', '--platform', 'frontend']);
  sdk(dir, ['add', 'mcp-db']);
  assert.ok(JSON.parse(read(dir, '.mcp.json')).mcpServers['database-readonly']);
  assert.ok(JSON.parse(read(dir, '.cursor/mcp.json')).mcpServers.context7.url);
  sdk(dir, ['remove', 'mcp-db']);
  assert.equal(JSON.parse(read(dir, '.mcp.json')).mcpServers['database-readonly'], undefined);
  sdk(dir, ['setup', '--yes', '--mcp', 'db']);
  assert.match(read(dir, 'specs-driven/config.yaml'), /components:\n {2}- mcp-db/);
  sdk(dir, ['setup', '--yes', '--mcp', 'none']);
  assert.doesNotMatch(read(dir, 'specs-driven/config.yaml'), /mcp-db/);
  sdk(dir, ['add', 'devcontainer']);
  assert.equal(run(dir, ['add', 'mcp']).status, 2, 'mandatory level modules follow their level');
  assert.equal(run(dir, ['add', 'bogus']).status, 2);
  assert.equal(run(dir, ['setup', '--yes', '--mcp', 'maybe']).status, 2);
  assert.equal(run(dir, ['setup', '--yes', '--no-mcp']).status, 2);
});

test('every registry entry has the fields setup, check and docs rely on', () => {
  for (const entry of MODULES) {
    for (const key of ['id', 'label', 'description', 'touches', 'files', 'check', 'offCheckIds']) assert.ok(entry[key], `${entry.id}.${key}`);
  }
  assert.match(read(root, 'CONTRIBUTING.md'), /src\/modules\.js/);
});
