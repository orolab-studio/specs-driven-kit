import fs from 'node:fs';
import path from 'node:path';
import { readConfig, writeConfig } from './config.js';
import { AREAS, DEFAULT_MODULES, WORKSPACE } from './constants.js';
import { ruleRel } from './layout.js';

const DEVCONTAINER_KEYS = ['REPO_NAME', 'CI_IMAGE', 'INSTALL_CMD'];
const COMMAND_KEYS = ['FORMAT_CMD', 'LINT_CMD', 'TYPECHECK_CMD', 'TEST_CMD', 'BUILD_CMD', 'MUTATION_CMD', 'BOUNDARY_CMD'];
const LAYOUT_TOKENS = { web: '<WEB_ROOT>', backend: '<API_ROOT>', db: '<DB_ROOT>', mobile: '<MOBILE_ROOT>' };
const SAFE_PATH = /^[A-Za-z0-9._/-]+$/;

function blank(value) {
  return value === undefined || value.trim() === '' || /<[A-Z][A-Z0-9_]*>/.test(value);
}

function readText(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function replaceInFile(file, from, to) {
  const text = readText(file);
  if (text.includes(from)) fs.writeFileSync(file, text.replaceAll(from, to));
}

function fillCommand(dir, key, value) {
  const file = path.join(dir, 'scripts', 'commands.env');
  const text = readText(file);
  const lines = text ? text.replace(/\n$/, '').split('\n') : [];
  const at = lines.findIndex((line) => line.startsWith(`${key}=`));
  const current = at === -1 ? undefined : lines[at].slice(key.length + 1);
  if (!blank(current)) return `kept ${key} (already set: ${current})`;
  if (at === -1) lines.push(`${key}=${value}`);
  else lines[at] = `${key}=${value}`;
  const next = `${lines.join('\n')}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  replaceInFile(path.join(dir, 'AGENTS.md'), `<${key}>`, value);
  return `filled ${key}`;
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
  if (!SAFE_PATH.test(value) || value.startsWith('/') || value.split('/').includes('..')) throw new Error(`Unsafe module path: ${value}`);
  const current = config.modules?.[area];
  const unused = current === DEFAULT_MODULES[area] && !fs.existsSync(path.join(dir, current));
  if (current && !blank(current) && !unused) return `kept modules.${area} (already set: ${current})`;
  const old = { ...DEFAULT_MODULES, ...config.modules };
  config.modules = { ...config.modules, [area]: value };
  fs.writeFileSync(path.join(dir, WORKSPACE, 'config.yaml'), writeConfig(config));
  for (const tool of config.tools || [config.tool]) {
    if (tool === 'codex') continue;
    replaceInFile(path.join(dir, ruleRel(tool, area, old)), `${old[area]}/**`, `${value}/**`);
  }
  replaceInFile(path.join(dir, 'AGENTS.md'), LAYOUT_TOKENS[area], value);
  return `filled modules.${area}`;
}

// Fill blank values only. Owner fields are for humans and are always rejected.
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
      if (!value) throw new Error(`rejected ${key}: empty value`);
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
