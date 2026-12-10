import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-fix-stubs-'));
for (const name of ['claude', 'gh', 'gitleaks', 'lefthook']) {
  const file = path.join(stubDir, name);
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, 0o755);
}

function sdk(dir, args, input) {
  return spawnSync(process.execPath, [bin, ...args], {
    cwd: dir,
    input,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${stubDir}:${process.env.PATH}`, SDK_SKIP_GH: '1' },
  });
}

const SPEC = `# billing

### REQ-001 Charge retry on timeout

When the payment gateway times out, the service shall retry the charge twice.

**Acceptance:**

- AC-charge-retry-001: Two retries happen.

### REQ-002 Refund window

When a customer asks for a refund within 30 days, the service shall refund it.

**Acceptance:**

- AC-charge-retry-002: Refund succeeds.

### REQ-003 Invoice email

When an invoice is created, the service shall email it to the customer.

**Acceptance:**

- AC-invoice-mail-001: Mail is sent.
`;

// A project with one shipped capability: billing, with its change archived and a test that carries an AC tag.
function shipped() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-fix-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"app"}\n');
  const setup = sdk(dir, ['setup', '--yes', '--tool', 'claude', '--platform', 'backend']);
  assert.equal(setup.status, 0, setup.stderr);
  fs.mkdirSync(path.join(dir, 'specs-driven/specs/billing'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/specs/billing/spec.md'), SPEC);
  const archived = path.join(dir, 'specs-driven/changes/archive/2026-11-01-charge-retry');
  fs.mkdirSync(path.join(archived, 'specs/billing'), { recursive: true });
  fs.writeFileSync(
    path.join(archived, 'specs/billing/spec.md'),
    '## ADDED Requirements\n\n### REQ-001 Charge retry on timeout\n\nWhen the gateway times out, the service shall retry.\n\n- AC-charge-retry-001: ok\n\n### REQ-002 Refund window\n\nWhen asked within 30 days, the service shall refund.\n\n- AC-charge-retry-002: ok\n',
  );
  fs.writeFileSync(path.join(archived, 'design.md'), '# Design: charge-retry\n\n## Files\n\n- `src/charge.js`: retry\n\n## Interfaces\n\n- none\n');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'src/charge.js'), 'export const charge = () => 1;\n');
  fs.writeFileSync(path.join(dir, 'src/mail.js'), 'export const mail = () => 1;\n');
  fs.writeFileSync(path.join(dir, 'test/mail.test.js'), "it('AC-invoice-mail-001 sends mail', () => {});\n");
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
  git('add', '-A');
  git('commit', '-qm', 'shipped', '--no-verify');
  return dir;
}

const lines = (result) => result.stdout.trim().split('\n');
const candidates = (result) => lines(result).filter((line) => /^REQ-/.test(line));

test('finds the origin REQ by file: design Files of the shipped change', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', 'customers charged twice', '--files', 'src/charge.js']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(candidates(result)[0], /^REQ-00[12]  billing  .*  \(file\)$/);
  assert.match(result.stdout, /created fix-customers-charged-twice  tier-0  Fixes: REQ-00[12]/);
});

test('finds the origin REQ by the AC tag in a test next to the file, via the requirement that holds the AC', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', 'mails go missing', '--files', 'src/mail.js']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(candidates(result)[0], 'REQ-003  billing  Invoice email  (ac)');
  assert.match(result.stdout, /Fixes: REQ-003/);
  const proposal = fs.readFileSync(path.join(dir, 'specs-driven/changes/fix-mails-missing/proposal.md'), 'utf8');
  assert.match(proposal, /^Origin: billing\/REQ-003 Invoice email$/m);
  assert.match(proposal, /^Fixes: REQ-003$/m);
  assert.match(proposal, /^Tier: tier-0$/m);
});

test('uses the changed files of the working tree when --files is not given', () => {
  const dir = shipped();
  fs.appendFileSync(path.join(dir, 'src/mail.js'), '// touched\n');
  const result = sdk(dir, ['fix', 'something is off']);
  assert.equal(candidates(result)[0], 'REQ-003  billing  Invoice email  (ac)');
});

test('finds the origin REQ by keyword in titles and text', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', 'refund window ignored for old orders']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(candidates(result)[0], 'REQ-002  billing  Refund window  (kw:refund,window)');
  assert.equal(candidates(result).length, 1);
});

test('--req skips the search and rejects an unknown id', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', 'refund window ignored', '--req', 'REQ-001']);
  assert.equal(candidates(result).length, 1);
  assert.match(candidates(result)[0], /^REQ-001  billing  Charge retry on timeout  \(given\)$/);
  assert.match(result.stdout, /Fixes: REQ-001/);
  const unknown = sdk(dir, ['fix', 'x y z', '--req', 'REQ-099']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /REQ-099 is not in specs-driven\/specs/);
});

test('no match still creates the change with Fixes: none, and validate passes', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', 'totally unrelated zebra']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /no origin REQ found/);
  assert.match(result.stdout, /Fixes: none/);
  const proposal = fs.readFileSync(path.join(dir, 'specs-driven/changes/fix-totally-unrelated-zebra/proposal.md'), 'utf8');
  assert.match(proposal, /^Fixes: none$/m);
  const validate = sdk(dir, ['validate', 'fix-totally-unrelated-zebra']);
  assert.equal(validate.status, 0, validate.stdout);
});

test('a tier-0 fix needs no delta and validates without edits, also with a slash or <PLACEHOLDER> in the text', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', 'GET /login returns 500 when <EMAIL> is empty', '--files', 'src/charge.js']);
  assert.equal(result.status, 0, result.stderr);
  const id = result.stdout.match(/created (\S+)/)[1];
  assert.equal(fs.existsSync(path.join(dir, 'specs-driven/changes', id, 'specs')), false);
  const validate = sdk(dir, ['validate', id]);
  assert.equal(validate.status, 0, validate.stdout);
  assert.match(validate.stdout, /: OK/);
  const design = fs.readFileSync(path.join(dir, 'specs-driven/changes', id, 'design.md'), 'utf8');
  assert.match(design, /`src\/charge\.js`/);
  const check = sdk(dir, ['check', id]);
  assert.doesNotMatch(check.stdout, /FAIL/);
});

test('output lists at most 3 candidates', () => {
  const dir = shipped();
  const extra = Array.from({ length: 6 }, (_, i) => `### REQ-1${i} Charge handling ${i}\n\nWhen a charge is retried, the service shall record it.\n\n**Acceptance:**\n\n- AC-more-${i}: ok\n`).join('\n');
  fs.appendFileSync(path.join(dir, 'specs-driven/specs/billing/spec.md'), `\n${extra}`);
  const result = sdk(dir, ['fix', 'charge retried twice is not recorded']);
  assert.equal(candidates(result).length, 3);
  assert.ok(lines(result).length <= 5, result.stdout);
});

test('the same bug text again relinks its change instead of creating another', () => {
  const dir = shipped();
  const first = sdk(dir, ['fix', 'refund window ignored for old orders']);
  assert.match(first.stdout, /created fix-refund-window-ignored-old-orders/);
  const again = sdk(dir, ['fix', 'refund window ignored for old orders', '--req', 'REQ-001']);
  assert.match(again.stdout, /relinked fix-refund-window-ignored-old-orders  tier-0  Fixes: REQ-001/);
  assert.equal(fs.readdirSync(path.join(dir, 'specs-driven/changes')).filter((name) => name.startsWith('fix-')).length, 1);
});

test('--hotfix records the follow-up, hints the hotfix branch, and check warns after 1 day only', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', 'refund window ignored for old orders', '--hotfix']);
  assert.match(result.stdout, /branch: hotfix\/fix-refund-window-ignored-old-orders/);
  const file = path.join(dir, 'specs-driven/changes/fix-refund-window-ignored-old-orders/proposal.md');
  const proposal = fs.readFileSync(file, 'utf8');
  assert.match(proposal, /^Hotfix: yes$/m);
  assert.match(proposal, /^Follow-up due: \d{4}-\d{2}-\d{2}$/m);
  assert.doesNotMatch(sdk(dir, ['check']).stdout, /hotfix-followup/);

  const old = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
  fs.writeFileSync(file, proposal.replace(/^Opened: .*$/m, `Opened: ${old}`));
  const warned = sdk(dir, ['check']);
  assert.match(warned.stdout, /WARN hotfix-followup .*fix-refund-window-ignored-old-orders.*no follow-up spec/);
  assert.doesNotMatch(warned.stdout, /^MISS hotfix-followup/m);

  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^Follow-up:$/m, 'Follow-up: refund-window-spec'));
  assert.match(sdk(dir, ['check']).stdout, /WARN hotfix-followup/, 'a link to a change that does not exist still warns');
  fs.mkdirSync(path.join(dir, 'specs-driven/changes/refund-window-spec'));
  fs.writeFileSync(path.join(dir, 'specs-driven/changes/refund-window-spec/proposal.md'), '# Proposal: refund-window-spec\n');
  assert.doesNotMatch(sdk(dir, ['check']).stdout, /hotfix-followup/);
});

const TRACE = `Customers are charged twice when the gateway "times out"
TypeError: Cannot read properties of undefined (reading 'id')
    at retry (/home/ci/app/src/charge.js:12:5)
    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)
    at Object.<anonymous> (/srv/other/node_modules/x/index.js:1:1)
`;

test('a pasted stack trace on stdin: prose is the summary, repo paths in the trace become files', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', '-'], TRACE);
  assert.equal(result.status, 0, result.stderr);
  assert.match(candidates(result)[0], /^REQ-001  billing  Charge retry on timeout  \(file/);
  const id = result.stdout.match(/created (\S+)/)[1];
  assert.equal(id, 'fix-customers-charged-twice-gateway-times');
  const folder = path.join(dir, 'specs-driven/changes', id);
  const proposal = fs.readFileSync(path.join(folder, 'proposal.md'), 'utf8');
  assert.match(proposal, /^Fix: Customers are charged twice when the gateway "times out" TypeError: Cannot read/m);
  assert.doesNotMatch(proposal, /task_queues|node_modules/);
  const design = fs.readFileSync(path.join(folder, 'design.md'), 'utf8');
  assert.match(design, /`src\/charge\.js`/);
  assert.doesNotMatch(design, /node_modules|index\.js/);
  assert.equal(sdk(dir, ['validate', id]).status, 0);
});

test('multi-line text with quotes as one argument, and a Python trace, do not break it', () => {
  const dir = shipped();
  const multi = sdk(dir, ['fix', 'mail "quoted" text\nsecond line with \'single\' quotes\n  File "/app/src/mail.js", line 3, in send']);
  assert.equal(multi.status, 0, multi.stderr);
  assert.equal(candidates(multi)[0], 'REQ-003  billing  Invoice email  (ac)');
  const id = multi.stdout.match(/created (\S+)/)[1];
  assert.equal(sdk(dir, ['validate', id]).status, 0);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/changes', id, 'design.md'), 'utf8'), /`src\/mail\.js`/);
});

test('chat text in another language gets an ascii id and a valid change', () => {
  const dir = shipped();
  const result = sdk(dir, ['fix', 'thanh toán bị trừ tiền 2 lần']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /created fix-thanh-toan-tru-tien-lan  tier-0/);
  const proposal = fs.readFileSync(path.join(dir, 'specs-driven/changes/fix-thanh-toan-tru-tien-lan/proposal.md'), 'utf8');
  assert.match(proposal, /^Fix: thanh toán bị trừ tiền 2 lần$/m);
  assert.equal(sdk(dir, ['validate', 'fix-thanh-toan-tru-tien-lan']).status, 0);
});

test('agents start the fix flow from a plain chat bug report; the command is only a shortcut', () => {
  const dir = shipped();
  const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
  assert.match(agents, /reports broken behavior in chat[\s\S]*follow the `fix` skill/);
  assert.match(agents, /`\/sdk:fix` is only a shortcut/);
  const skill = fs.readFileSync(path.join(dir, '.claude/skills/fix/SKILL.md'), 'utf8');
  assert.match(skill.split('\n').find((line) => line.startsWith('description:')), /plain chat, in any language/);
  assert.match(skill, /Never search the repo to fill flags/);
  assert.match(skill, /Do not mention the command/);
  assert.match(skill, /Never read whole spec files or `feature-map\.md`/);
  assert.ok(skill.split('\n').length < 30, 'the skill stays short');
});
