import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE } from './constants.js';

export function configPath(dir) {
  return path.join(dir, WORKSPACE, 'config.yaml');
}

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseConfig(text) {
  const config = { areas: [], owners: [], modules: {} };
  let section = null;
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (raw.trim() === 'areas:') {
      section = 'areas';
      continue;
    }
    if (raw.trim() === 'tools:') {
      section = 'tools';
      config.tools = [];
      continue;
    }
    if (raw.trim() === 'platforms:') {
      section = 'platforms';
      config.platforms = [];
      continue;
    }
    if (raw.trim() === 'components:') {
      section = 'components';
      config.components = [];
      continue;
    }
    if (raw.trim() === 'owners:') {
      section = 'owners';
      continue;
    }
    if (raw.trim() === 'modules:') {
      section = 'modules';
      continue;
    }
    if (raw.trim() === 'review:') {
      section = 'review';
      config.review = {};
      continue;
    }
    if (section === 'areas' && raw.trim().startsWith('- ')) {
      config.areas.push(unquote(raw.trim().slice(2)));
      continue;
    }
    if (section === 'tools' && raw.trim().startsWith('- ')) {
      config.tools.push(unquote(raw.trim().slice(2)));
      continue;
    }
    if (section === 'platforms' && raw.trim().startsWith('- ')) {
      config.platforms.push(unquote(raw.trim().slice(2)));
      continue;
    }
    if (section === 'components' && raw.trim().startsWith('- ')) {
      config.components.push(unquote(raw.trim().slice(2)));
      continue;
    }
    if (section === 'owners' && raw.trim().startsWith('- ')) {
      config.owners.push(unquote(raw.trim().slice(2)));
      continue;
    }
    if (section === 'modules' && raw.startsWith('  ') && !raw.startsWith('   -')) {
      const match = raw.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (match) config.modules[match[1]] = unquote(match[2]);
      continue;
    }
    if (section === 'review' && raw.startsWith('  ') && !raw.trim().startsWith('- ')) {
      const match = raw.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (match) {
        const value = unquote(match[2]);
        config.review[match[1]] = /^[0-9]+$/.test(value) ? Number(value) : value;
      }
      continue;
    }
    section = null;
    const match = raw.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = unquote(match[2]);
    if (key === 'levels') value = value.replace(/[[\]]/g, '').split(',').map((part) => Number(part.trim())).filter((part) => Number.isInteger(part));
    config[key] = value;
  }
  return config;
}

const CONFIG_RESERVED = new Set(['schema', 'tool', 'tools', 'components', 'platforms', 'owner', 'owners', 'areas', 'modules', 'levels', 'review']);

export function writeConfig(config) {
  const extras = Object.entries(config).filter(
    ([key, value]) => !CONFIG_RESERVED.has(key) && (typeof value === 'string' || typeof value === 'number'),
  );
  const maxAutoRuns = Number.isInteger(config.review?.maxAutoRuns) ? config.review.maxAutoRuns : 3;
  const lines = [
    'schema: level-up',
    `tool: ${config.tool}`,
    'tools:',
    ...(config.tools || [config.tool]).map((name) => `  - ${name}`),
    ...(config.levels?.length ? ['# Adoption levels 1-8 (bash scripts/sdk level). Missing means all.', `levels: [${config.levels.join(', ')}]`] : []),
    `owner: ${JSON.stringify(config.owner)}`,
    ...(config.owners?.length ? ['owners:', ...config.owners.map((name) => `  - ${JSON.stringify(name)}`)] : []),
    '# Optional modules (sdk modules lists them). Empty means none.',
    'components:',
    ...(config.components || []).map((name) => `  - ${name}`),
    ...(config.platforms?.length ? ['platforms:', ...config.platforms.map((name) => `  - ${name}`)] : []),
    'areas:',
    ...config.areas.map((area) => `  - ${area}`),
    'modules:',
    ...Object.entries(config.modules || {}).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`),
    'review:',
    `  maxAutoRuns: ${maxAutoRuns}`,
    ...extras.map(([key, value]) => `${key}: ${JSON.stringify(value)}`),
    '',
  ];
  return lines.join('\n');
}

export function selectedTools(config) {
  if (!config) return [];
  if (Array.isArray(config.tools) && config.tools.length) return config.tools;
  return config.tool ? [config.tool] : [];
}

export function readConfig(dir) {
  const file = configPath(dir);
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  if (/^(<{7} |={7}$|>{7} )/m.test(text)) {
    throw new Error(`${path.relative(dir, file)} has unresolved merge conflict markers. Resolve the conflict, then run setup again.`);
  }
  return parseConfig(text);
}
