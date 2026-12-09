import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripToBody, wrapInstruction } from '../src/layout.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('tool files are generated from one instruction body', () => {
  let body = fs.readFileSync(path.join(root, 'templates/instruction.md'), 'utf8');
  if (!body.endsWith('\n')) body += '\n';
  const claude = wrapInstruction('claude', body);
  const codex = wrapInstruction('codex', body);
  const kiro = wrapInstruction('kiro', body);
  assert.equal(claude, codex);
  assert.equal(stripToBody(claude), body);
  assert.equal(stripToBody(kiro), body);
  assert.match(kiro, /inclusion: always/);
  assert.equal(fs.existsSync(path.join(root, 'templates/instructions')), false);
  assert.equal(fs.existsSync(path.join(root, 'templates/commands/new.md')), true);
  assert.equal(fs.existsSync(path.join(root, 'templates/docs')), false);
});

test('package is @orolab/specs-driven-kit and publishes publicly', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@orolab/specs-driven-kit');
  assert.notEqual(pkg.private, true);
  assert.equal(pkg.publishConfig.access, 'public');
  assert.equal(pkg.bin['specs-driven-kit'], './bin/specs-driven-kit.js');
  assert.equal(pkg.bin.sdk, './bin/specs-driven-kit.js');
  assert.deepEqual(pkg.dependencies, undefined);
});

test('markdown links resolve', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) files.push(full);
    }
  };
  walk(root);
  const missing = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
    for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || target.startsWith('http://') || target.startsWith('https://')) continue;
      if (!fs.existsSync(path.resolve(path.dirname(file), target))) {
        missing.push(`${path.relative(root, file)} -> ${target}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('PR template asks for a ticket, backlog link, screenshots, and evidence', () => {
  const pr = fs.readFileSync(path.join(root, 'templates/github/pull_request_template.md'), 'utf8');
  const headings = pr.match(/^## .+$/gm);
  assert.deepEqual(headings, [
    '## Reference / Ticket',
    '## Backlog link',
    '## Change',
    '## Screenshots / recordings (if any)',
    '## Evidence artifacts (if any)',
    '## Checklist',
  ]);
  const section = (name) => pr.split(`## ${name}`)[1].split('\n## ')[0];
  assert.match(section('Reference / Ticket'), /<!-- Required\./);
  assert.match(section('Backlog link'), /specs-driven\/specs\/<capability>\/spec\.md/);
  assert.match(section('Change'), /specs-driven\/changes\/<id>\//);
  assert.match(section('Screenshots / recordings (if any)'), /<!-- Optional\..*before and after/);
  assert.match(section('Evidence artifacts (if any)'), /<!-- Optional\..*Playwright traces/);
  const reviewer = fs.readFileSync(path.join(root, 'templates/skills/reviewer/SKILL.md'), 'utf8');
  assert.match(reviewer, /empty `Reference \/ Ticket`/);
  assert.match(reviewer, /never block because they are empty/);
});

test('sdk draft fills the kit PR template with the change id', async () => {
  const { draftBody } = await import('../src/github.js');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-draft-'));
  assert.equal(draftBody(dir, 'add-login'), 'specs-driven/changes/add-login/');
  fs.mkdirSync(path.join(dir, '.github'));
  fs.writeFileSync(path.join(dir, '.github/PULL_REQUEST_TEMPLATE.md'), '# Ours\n');
  assert.equal(draftBody(dir, 'add-login'), 'specs-driven/changes/add-login/');
  fs.mkdirSync(path.join(dir, '.github/PULL_REQUEST_TEMPLATE'));
  fs.copyFileSync(path.join(root, 'templates/github/pull_request_template.md'), path.join(dir, '.github/PULL_REQUEST_TEMPLATE/specs-driven.md'));
  const body = draftBody(dir, 'add-login');
  assert.match(body, /## Reference \/ Ticket/);
  assert.match(body, /Plan: `specs-driven\/changes\/add-login\/`/);
  assert.doesNotMatch(body, /<id>/);
});
