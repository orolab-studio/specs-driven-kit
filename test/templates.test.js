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
