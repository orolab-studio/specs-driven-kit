// Regression tests for the L1-L8 audit of 0.8.0: each bypass the audit found must now be blocked.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin/specs-driven-kit.js');
const hasGitleaks = spawnSync('gitleaks', ['version']).status === 0;

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-af-'));
}

function git(dir, ...args) {
  return spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function repo() {
  const dir = tmp();
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'dev@example.com');
  git(dir, 'config', 'user.name', 'dev');
  return dir;
}

function setup(dir, args = []) {
  return spawnSync(process.execPath, [bin, '--yes', '--owner', 'shinz', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1' } });
}

// CI installs gitleaks (test.yml), so there this test must run, not skip.
test('first commit after a fresh backend or fullstack install passes the real gitleaks hook', { skip: !hasGitleaks && !process.env.CI }, () => {
  assert.ok(hasGitleaks, 'gitleaks must be on PATH in CI');
  for (const platform of ['backend', 'fullstack']) {
    const dir = repo();
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"x","scripts":{"test":"node -e 0"}}\n');
    const out = setup(dir, ['--tool', 'claude', '--platform', platform]);
    assert.equal(out.status, 0, out.stderr);
    assert.ok(fs.existsSync(path.join(dir, 'specs-driven/manifest.json')));
    git(dir, 'add', '-A');
    const commit = git(dir, 'commit', '-q', '-m', 'init');
    assert.equal(commit.status, 0, `${platform}: ${commit.stdout}${commit.stderr}`);
    // A real secret is still caught.
    fs.writeFileSync(path.join(dir, 'leak.txt'), `aws_key = "AKIA${'4QWERTYUIOPASDFG'}"\n`);
    git(dir, 'add', 'leak.txt');
    assert.notEqual(git(dir, 'commit', '-q', '-m', 'leak').status, 0);
  }
});
