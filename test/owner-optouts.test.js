import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
const review = '.github/workflows/agent-review.yml';
const cap = 'scripts/review-cap.sh';
const dev = '.devcontainer/devcontainer.json';
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));
const opts = (dir) => ({ cwd: dir, encoding: 'utf8' });

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-optout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['init', '-q'], opts(dir)).status, 0);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app","scripts":{"test":"node --test"}}\n');
  // Test the real CLI but keep networked install/doctor probes local.
  const tools = path.join(dir, 'bin');
  fs.mkdirSync(tools);
  for (const tool of ['claude', 'gh', 'gitleaks', 'jq', 'lefthook', 'npx']) {
    fs.writeFileSync(path.join(tools, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  const run = (...args) => spawnSync(process.execPath, [bin, ...args], {
    ...opts(dir), env: { ...process.env, SDK_SKIP_GH: '1', PATH: `${tools}${path.delimiter}${process.env.PATH}` },
  });
  const sdk = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout;
  };
  sdk('setup', '--yes', '--owner', 'owner', '--levels', '1,2,3,4,5,6');
  assert.equal(spawnSync('git', ['add', 'package.json'], opts(dir)).status, 0);
  return { dir, sdk, run, manifest: () => JSON.parse(read(dir, 'specs-driven/manifest.json')),
    index: () => spawnSync('git', ['ls-files', '--stage'], opts(dir)).stdout };
}

test('explicit removals survive setup and level changes, including after manual deletion', (t) => {
  const { dir, sdk, run, manifest, index } = fixture(t);
  const before = index();
  fs.unlinkSync(path.join(dir, review));
  const dry = sdk('remove', review, cap, '--dry-run');
  assert.match(dry, /would-remove scripts\/review-cap\.sh/);
  assert.equal(manifest().removed, undefined);
  assert.ok(exists(dir, cap));
  sdk('remove', review, cap);
  sdk('setup', '--yes');
  sdk('level', 'remove', '5');
  sdk('level', 'add', '6');
  assert.deepEqual(manifest().removed, [review, cap]);
  assert.ok(!exists(dir, review));
  assert.ok(!exists(dir, cap));
  const report = run('check').stdout;
  assert.match(report, /^SKIP agent-review .*\(removed by owner\)/m);
  assert.match(report, /^SKIP review-cap .*\(removed by owner\)/m);
  assert.equal(index(), before);
});

test('a feature opt-out keeps edited files; exact path deletion is limited to unchanged kit files', (t) => {
  const { dir, sdk, run, manifest } = fixture(t);
  fs.appendFileSync(path.join(dir, review), '\n# Local project note\n');
  assert.equal(run('remove', review).status, 2);
  assert.equal(run('remove', 'package.json').status, 2);
  assert.equal(run('remove', '../outside.txt').status, 2);
  assert.equal(manifest().removed, undefined);
  sdk('remove', 'agent-review');
  assert.match(read(dir, review), /# Local project note/);
  // Do not break a workflow the owner kept. A missing dependency is still visible.
  assert.ok(exists(dir, cap));
  sdk('setup', '--yes');
  assert.ok(exists(dir, cap));
  fs.unlinkSync(path.join(dir, cap));
  assert.match(run('check').stdout, /^MISS review-cap /m);
});

test('the devcontainer opts out independently of L2, persists, and can be restored', (t) => {
  const { dir, sdk, run, manifest } = fixture(t);
  assert.ok(exists(dir, dev));
  sdk('remove', 'devcontainer');
  assert.match(run('check').stdout, /^SKIP devcontainer .*\(removed by owner\)/m);
  sdk('setup', '--yes');
  assert.ok(!exists(dir, dev));
  assert.ok(exists(dir, '.mcp.json'));
  assert.match(read(dir, 'specs-driven/config.yaml'), /levels: \[1, 2, 3, 4, 5, 6\]/);
  sdk('add', 'devcontainer');
  assert.ok(exists(dir, dev));
  assert.equal(manifest().removed, undefined);
  sdk('setup', '--yes', '--no-devcontainer');
  assert.ok(!exists(dir, dev));
});

test('owner acceptance is visible, scoped to the observed MISS, and does not waive safety gates', (t) => {
  const { dir, sdk, run, manifest, index } = fixture(t);
  const before = index();
  fs.writeFileSync(path.join(dir, '.github/copilot-instructions.md'), 'Existing Codereview rules.\n');
  assert.match(run('check').stdout, /^MISS one-agent .*copilot-instructions/m);
  assert.equal(run('accept', 'one-agent').status, 2);
  sdk('accept', 'one-agent', '--reason', 'Copilot and Claude have different responsibilities.');
  sdk('setup', '--yes');
  assert.equal(manifest().accepted['one-agent'].reason, 'Copilot and Claude have different responsibilities.');
  assert.match(run('check').stdout, /^ACCEPTED one-agent .*owner accepted MISS/m);
  const accepted = JSON.parse(run('check', '--json').stdout).items.find(({id}) => id === 'one-agent');
  assert.equal(accepted.ok, false, 'JSON still exposes the raw MISS');
  assert.ok(accepted.accepted);
  fs.appendFileSync(path.join(dir, 'CLAUDE.md'), '\n## Commands\n');
  assert.match(run('check').stdout, /^MISS one-agent .*CLAUDE\.md/m);
  fs.unlinkSync(path.join(dir, '.gitleaks.toml'));
  assert.equal(run('accept', 'gitleaks', '--reason', 'Not today').status, 2);
  assert.match(run('check').stdout, /^MISS gitleaks/m);
  sdk('unaccept', 'one-agent');
  assert.equal(manifest().accepted, undefined);
  assert.equal(index(), before);
});
