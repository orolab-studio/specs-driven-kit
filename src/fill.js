import fs from 'node:fs';
import path from 'node:path';
import { moduleGuess, readConfig } from './config.js';
import { AREAS, DEFAULT_MODULES, MARKER, WORKSPACE } from './constants.js';
import { guessMarker, validModulePath } from './stack.js';
import { ruleRel } from './layout.js';

const DEVCONTAINER_KEYS = ['REPO_NAME', 'CI_IMAGE', 'INSTALL_CMD'];
const COMMAND_KEYS = ['FORMAT_CMD', 'LINT_CMD', 'TYPECHECK_CMD', 'TEST_CMD', 'BUILD_CMD', 'MUTATION_CMD', 'BOUNDARY_CMD'];
const LAYOUT_TOKENS = { web: '<WEB_ROOT>', backend: '<API_ROOT>', db: '<DB_ROOT>', mobile: '<MOBILE_ROOT>' };
const COMMAND_LABEL = { BUILD_CMD: 'Build', TEST_CMD: 'Test', LINT_CMD: 'Lint' };

function blank(value) {
  return value === undefined || value.trim() === '' || /<[A-Z][A-Z0-9_]*>/.test(value);
}

function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function editAgentSection(dir, heading, transform) {
  const file = path.join(dir, 'AGENTS.md');
  const text = readText(file);
  const marker = text.indexOf(MARKER);
  if (marker < 0) return;
  const start = text.indexOf(`\n## ${heading}\n`, marker);
  if (start < 0) return;
  const end = text.indexOf('\n## ', start + heading.length + 5);
  if (end < 0) return;
  const section = text.slice(start, end);
  const adjusted = transform(section);
  if (adjusted !== section) fs.writeFileSync(file, text.slice(0, start) + adjusted + text.slice(end));
}

function fillCommand(dir, key, value) {
  const file = path.join(dir, 'scripts', 'commands.env');
  const text = readText(file);
  const lines = text ? text.replace(/\n$/, '').split('\n') : [];
  const at = lines.findIndex((line) => line.startsWith(`${key}=`));
  const current = at === -1 ? undefined : lines[at].slice(key.length + 1);
  const guessed = at > 0 && lines[at - 1] === guessMarker(key, current);
  if (!blank(current) && !guessed) return `kept ${key} (already set: ${current})`;
  if (at === -1) lines.push(`${key}=${value}`);
  else lines.splice(guessed ? at - 1 : at, guessed ? 2 : 1, `${key}=${value}`);
  const next = `${lines.join('\n')}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  const label = COMMAND_LABEL[key];
  if (label) editAgentSection(dir, 'Commands', (section) => {
    const unset = 'not configured in scripts/commands.env';
    const old = guessed ? `\`${current}\`` : current === '' ? unset : `\`<${key}>\``;
    const next = value ? `\`${value}\`` : unset;
    return section.replace(`- ${label}: ${old}`, () => `- ${label}: ${next}`);
  });
  return guessed ? `overwrote guess ${key}` : `filled ${key}`;
}

function fillDevcontainerKey(dir, key, value) {
  if (/["\\]/.test(value)) throw new Error(`rejected ${key}: quotes and backslashes are not allowed`);
  let changed = false;
  for (const rel of ['.devcontainer/devcontainer.json', 'specs-driven/PLAYBOOK.md']) {
    const file = path.join(dir, rel);
    const text = readText(file);
    if (text.includes(`<${key}>`)) {
      fs.writeFileSync(file, text.replaceAll(`<${key}>`, value));
      changed = true;
    }
  }
  return changed ? `filled ${key}` : `kept ${key} (already set)`;
}

function fillModule(dir, area, value) {
  const config = readConfig(dir);
  if (!config) throw new Error('No specs-driven/config.yaml. Run setup first.');
  const current = config.modules?.[area];
  const guessed = Boolean(current && config.moduleGuesses?.[area] === current);
  if (current && !blank(current) && !guessed) return `kept modules.${area} (already set: ${current})`;
  if (!validModulePath(dir, value)) throw new Error(`Module path does not exist inside this checkout: ${value}`);
  const old = { ...DEFAULT_MODULES, ...config.modules };
  const file = path.join(dir, WORKSPACE, 'config.yaml');
  const text = readText(file);
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^modules:[ \t]*(?:#.*)?$/.test(line));
  if (start < 0) lines.push('modules:', `  ${area}: ${JSON.stringify(value)}`);
  else {
    let end = start + 1;
    while (end < lines.length && /^\s+[\S]/.test(lines[end])) end += 1;
    const at = lines.findIndex((line, i) => i > start && i < end && line.trimStart().startsWith(`${area}:`));
    const replace = `  ${area}: ${JSON.stringify(value)}`;
    if (at < 0) lines.splice(end, 0, replace);
    else {
      const first = guessed && lines[at - 1]?.trim() === moduleGuess(area, current) ? at - 1 : at;
      lines.splice(first, at - first + 1, replace);
    }
  }
  fs.writeFileSync(file, lines.join(text.includes('\r\n') ? '\r\n' : '\n'));
  for (const tool of config.tools || [config.tool]) {
    if (tool === 'codex') continue;
    const rule = path.join(dir, ruleRel(tool, area, old));
    const ruleText = readText(rule);
    const frontmatterEnd = ruleText.indexOf('\n---\n', 4);
    if (ruleText.startsWith('---\n') && frontmatterEnd > 0 && ruleText.includes(MARKER)) {
      const frontmatter = ruleText.slice(0, frontmatterEnd);
      const adjusted = frontmatter.replace(`${old[area]}/**`, () => `${value}/**`);
      if (adjusted !== frontmatter) fs.writeFileSync(rule, adjusted + ruleText.slice(frontmatterEnd));
    }
  }
  editAgentSection(dir, 'Layout', (section) => {
    const newRow = `- \`${value}\`: ${area} module`;
    if (current && guessed) return section.replace(`- \`${current}\`: ${area} module`, () => newRow);
    if (section.includes(LAYOUT_TOKENS[area])) return section.replace(LAYOUT_TOKENS[area], () => value);
    const unset = '- Module paths are not configured yet; see `specs-driven/config.yaml`.';
    if (section.includes(unset)) return section.replace(unset, () => newRow);
    return section.replace('\n## Layout\n\n', () => `\n## Layout\n\n${newRow}\n`);
  });
  return guessed ? `overwrote guess modules.${area}` : `filled modules.${area}`;
}

// Fill blanks and unchanged guesses only. Owner fields are for humans and are always rejected.
export function fillValues(dir, pairs) {
  const lines = [];
  let ok = pairs.length > 0;
  if (!pairs.length) lines.push('usage: bash scripts/sdk fill KEY=VALUE ... (keys: ' + [...COMMAND_KEYS, ...DEVCONTAINER_KEYS, 'modules.<web|backend|db|mobile>'].join(', ') + ')');
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    const key = at === -1 ? pair : pair.slice(0, at);
    const value = at === -1 ? '' : pair.slice(at + 1).trim();
    try {
      if (/owner/i.test(key)) throw new Error(`rejected ${key}: a human sets the owner`);
      if (!value && (at === -1 || !COMMAND_KEYS.includes(key))) throw new Error(`rejected ${key}: empty value`);
      if (/[\r\n]/.test(value)) throw new Error(`rejected ${key}: newline in value`);
      if (DEVCONTAINER_KEYS.includes(key)) lines.push(fillDevcontainerKey(dir, key, value));
      else if (COMMAND_KEYS.includes(key)) lines.push(fillCommand(dir, key, value));
      else if (key.startsWith('modules.') && AREAS[key.slice(8)]) lines.push(fillModule(dir, key.slice(8), value));
      else throw new Error(`rejected ${key}: unknown key`);
    } catch (error) {
      ok = false;
      lines.push(error.message.startsWith('rejected') ? error.message : `rejected ${key}: ${error.message}`);
    }
  }
  return { ok, lines };
}
