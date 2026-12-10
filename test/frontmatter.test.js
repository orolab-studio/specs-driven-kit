// Anthropic frontmatter rules: https://code.claude.com/docs/en/skills, /sub-agents, /permissions
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const templates = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates');

function files(dir, name) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full, name);
    return !name || entry.name === name ? [full] : [];
  });
}

function frontmatter(file) {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith('---\n'), `${file}: frontmatter must be the first line`);
  const end = text.indexOf('\n---\n', 4);
  assert.ok(end > 0, `${file}: frontmatter is not closed`);
  const fields = {};
  for (const line of text.slice(4, end).split('\n')) {
    const match = line.match(/^([a-z-]+):\s*(.*)$/);
    assert.ok(match, `${file}: unreadable line "${line}"`);
    fields[match[1]] = match[2];
  }
  return fields;
}

test('every skill says what it does and when to use it (name matches its folder)', () => {
  for (const file of files(path.join(templates, 'skills'), 'SKILL.md')) {
    const fm = frontmatter(file);
    assert.equal(fm.name, path.basename(path.dirname(file)), file);
    assert.match(fm.description, /\bUse (when|once|whenever)\b|\bwhen\b/i, `${file}: description needs a "when"`);
    assert.ok(fm.description.length <= 1536, file);
  }
});

test('every command has a description; argument-hint is quoted so YAML keeps it a string', () => {
  for (const file of files(path.join(templates, 'commands'))) {
    const fm = frontmatter(file);
    assert.ok(fm.description, file);
    if (fm['argument-hint']) assert.match(fm['argument-hint'], /^".*"$/, file);
    if (fm['disable-model-invocation']) assert.match(fm['disable-model-invocation'], /^(true|false)$/, file);
    if (fm['allowed-tools']) assert.doesNotMatch(fm['allowed-tools'], /:\*/, `${file}: use the space form Bash(git diff *)`);
  }
});

test('the reviewer subagent is read-only', () => {
  const fm = frontmatter(path.join(templates, 'agents/reviewer.md'));
  assert.equal(fm.name, 'reviewer');
  assert.ok(fm.description);
  assert.doesNotMatch(fm.tools, /Edit|Write|MultiEdit|NotebookEdit/);
});

test('workflow and agent-run allowedTools use the space form, never :*', () => {
  const targets = [path.join(templates, 'agent-runs.txt'), ...files(path.join(templates, 'github/workflows'))];
  for (const file of targets) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Bash\([^)]*:\*\)/, file);
  }
});
