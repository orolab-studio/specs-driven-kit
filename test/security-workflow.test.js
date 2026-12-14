import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
const template = fs.readFileSync(new URL('../templates/github/workflows/ci.yml', import.meta.url), 'utf8');

test('L5 fresh setup installs the stock security steps; existing CI stays untouched', (t) => {
  for (const existing of [false, true]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-security-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q', dir]);
    const workflows = path.join(dir, '.github/workflows');
    const ours = 'name: custom\non: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n';
    if (existing) {
      fs.mkdirSync(workflows, { recursive: true });
      fs.writeFileSync(path.join(workflows, 'custom.yml'), ours);
    }
    execFileSync(process.execPath, [cli, 'setup', '--yes', '--levels', '5', '--tool', 'claude', '--owner', 'ada'], { cwd: dir });
    const installed = path.join(workflows, 'ci.yml');
    if (existing) {
      assert.equal(fs.readFileSync(path.join(workflows, 'custom.yml'), 'utf8'), ours);
      assert.equal(fs.existsSync(installed), false);
      continue;
    }
    const text = fs.readFileSync(installed, 'utf8');
    assert.match(text, /name: semgrep\n *if: env\.CI_LANE != 'hotfix'[\s\S]*?semgrep ci --config p\/default/);
    assert.match(text, /name: OSV-Scanner\n *if: env\.CI_LANE != 'hotfix'\n *run:/);
    assert.match(text, /name: dependency review\n *if: \|\n[^\n]*pull_request[^\n]*\n[^\n]*vars\.SDK_DEPENDENCY_REVIEW == 'true'\n *uses: actions\/dependency-review-action@[a-f0-9]{40}/);
    assert.doesNotMatch(text, /pull_request_target|security-events: write|continue-on-error/);
  }
});

test('OSV installation verifies the binary before use and propagates scan errors', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-osv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const commands = template.match(/- name: OSV-Scanner\n[^\n]+\n +run: \|\n((?: {10}[^\n]*\n)+)/)[1]
    .replace(/^ {10}/gm, '');
  assert.match(commands, /releases\/download\/v\d+\.\d+\.\d+\/osv-scanner_linux_amd64/);
  const curl = `#!/bin/bash
while [[ "$1" != --output ]]; do shift; done
cp "$FIXTURE" "$2"
`;
  fs.writeFileSync(path.join(dir, 'curl'), curl, { mode: 0o755 });
  const fixture = path.join(dir, 'scanner');
  const binary = '#!/bin/bash\nprintf "%s\\n" "$*" > "$SCAN_CALL"\nexit "$SCAN_EXIT"\n';
  fs.writeFileSync(fixture, binary);
  const marker = path.join(dir, 'scan-called');
  const run = (script, code) => spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, RUNNER_TEMP: dir, PATH: dir + path.delimiter + process.env.PATH, FIXTURE: fixture, SCAN_CALL: marker, SCAN_EXIT: String(code) },
  });
  const bad = run(commands, 0);
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stderr, /checksum mismatch/);
  assert.equal(fs.existsSync(marker), false);
  const digest = createHash('sha256').update(binary).digest('hex');
  const trusted = commands.replace(/[a-f0-9]{64}/, digest);
  assert.equal(run(trusted, 0).status, 0);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'scan source --recursive --no-resolve --allow-no-lockfiles .\n');
  assert.equal(run(trusted, 1).status, 1, 'findings fail the step');
  assert.equal(run(trusted, 127).status, 127, 'tool errors fail the step');
  assert.deepEqual(fs.readdirSync(dir).filter((file) => file.startsWith('osv-scanner.')), []);
});
