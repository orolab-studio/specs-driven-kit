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
    if (raw.trim() === 'owners:') {
      section = 'owners';
      continue;
    }
    if (raw.trim() === 'modules:') {
      section = 'modules';
      continue;
    }
    if (section === 'areas' && raw.trim().startsWith('- ')) {
      config.areas.push(unquote(raw.trim().slice(2)));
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
    section = null;
    const match = raw.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = unquote(match[2]);
    if (key === 'level') value = Number(value);
    config[key] = value;
  }
  return config;
}

export function writeConfig(config) {
  const lines = [
    'schema: level-up',
    `tool: ${config.tool}`,
    `owner: ${JSON.stringify(config.owner)}`,
    ...(config.owners?.length ? ['owners:', ...config.owners.map((name) => `  - ${JSON.stringify(name)}`)] : []),
    'areas:',
    ...config.areas.map((area) => `  - ${area}`),
    'modules:',
    ...Object.entries(config.modules).map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`),
    '',
  ];
  return lines.join('\n');
}

export function readConfig(dir) {
  const file = configPath(dir);
  if (!fs.existsSync(file)) return null;
  return parseConfig(fs.readFileSync(file, 'utf8'));
}
