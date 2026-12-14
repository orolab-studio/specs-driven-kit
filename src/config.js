import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE } from './constants.js';
import { LEVEL_SCHEMA, closeLevels, migrateLevels } from './levels.js';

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
  let previous = '';
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const marker = previous.trim();
    previous = raw;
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
    if (raw.trim() === 'review:' || raw.trim() === 'limits:') {
      section = raw.trim().slice(0, -1);
      config[section] = {};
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
      if (match) {
        const value = unquote(match[2]);
        config.modules[match[1]] = value;
        if (marker === moduleGuess(match[1], value)) (config.moduleGuesses ||= {})[match[1]] = value;
      }
      continue;
    }
    if ((section === 'review' || section === 'limits') && raw.startsWith('  ') && !raw.trim().startsWith('- ')) {
      const match = raw.trim().match(/^([A-Za-z0-9_-]+):\s*([^#]*)/);
      if (match) {
        const value = unquote(match[2]);
        config[section][match[1]] = /^[0-9]+$/.test(value) ? Number(value) : value;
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
  return migrateConfig(config);
}

// Configs written before the Level-Up numbering (0.8.0 and earlier) are migrated on read:
// levels are renumbered (see migrateLevels) and the old optional devcontainer/mcp modules,
// now part of L2, add L2. A config without `levels:` keeps all eight, as before.
function migrateConfig(config) {
  if (config.schema === LEVEL_SCHEMA) return config;
  const had = Array.isArray(config.components) ? config.components : [];
  if (Array.isArray(config.levels) && config.levels.length) {
    const sandbox = had.includes('devcontainer') || had.includes('mcp');
    config.levels = migrateLevels(config.levels);
    if (sandbox && !config.levels.includes(2)) config.levels = closeLevels([...config.levels, 2]).levels;
  }
  // The old mcp module was the read-only database server: it is the mcp-db module now.
  if (had.includes('mcp')) config.components = [...new Set([...had.filter((id) => id !== 'mcp' && id !== 'devcontainer'), 'mcp-db'])];
  else if (had.length) config.components = had.filter((id) => id !== 'devcontainer');
  config.migratedFrom = config.schema || 'level-up';
  config.schema = LEVEL_SCHEMA;
  return config;
}

// [estimate] values of the Level-Up spec. Teams tune them in `limits:`.
export const LIMITS = {
  rules: 3,
  skills: 3,
  planLines: 70,
  sessions: 3,
  preCommitSeconds: 30,
  hotfixFollowupDays: 1,
  maxCriteria: 7,
  mutationMin: 70,
  maxAgentPrs: 5,
};

const LIMIT_NOTES = {
  rules: 'L1 scoped rules for the busiest areas',
  skills: 'L1 skills for the most repeated tasks',
  planLines: 'L3 plan fits one screen (proposal + design, non-empty lines)',
  sessions: 'L4/L7 task worktrees (sessions) per dev',
  preCommitSeconds: 'L5 pre-commit budget',
  hotfixFollowupDays: 'L5 hotfix follow-up PR',
  maxCriteria: 'L6 acceptance criteria per requirement before a split',
  mutationMin: 'L6 mutation score floor (%)',
  maxAgentPrs: 'L8 open agent PRs',
};

export function limitsOf(config) {
  const out = { ...LIMITS };
  for (const [key, value] of Object.entries(config?.limits || {})) if (key in LIMITS && Number.isInteger(value) && value > 0) out[key] = value;
  return out;
}

export const moduleGuess = (key, value) => `# guessed by setup: modules.${key}=${value}`;

const CONFIG_RESERVED = new Set(['schema', 'tool', 'tools', 'components', 'platforms', 'owner', 'owners', 'areas', 'modules', 'moduleGuesses', 'levels', 'review', 'limits', 'migratedFrom']);

export function writeConfig(config) {
  const extras = Object.entries(config).filter(
    ([key, value]) => !CONFIG_RESERVED.has(key) && (typeof value === 'string' || typeof value === 'number'),
  );
  const maxAutoRuns = Number.isInteger(config.review?.maxAutoRuns) ? config.review.maxAutoRuns : 3;
  const lines = [
    `schema: ${LEVEL_SCHEMA}`,
    `tool: ${config.tool}`,
    'tools:',
    ...(config.tools || [config.tool]).map((name) => `  - ${name}`),
    ...(config.levels?.length ? ['# Level-Up levels 1-8, cumulative (bash scripts/sdk level). Missing means all.', `levels: [${config.levels.join(', ')}]`] : []),
    `owner: ${JSON.stringify(config.owner)}`,
    ...(config.owners?.length ? ['owners:', ...config.owners.map((name) => `  - ${JSON.stringify(name)}`)] : []),
    '# Optional modules (bash scripts/sdk modules). Empty means none.',
    'components:',
    ...(config.components || []).map((name) => `  - ${name}`),
    ...(config.platforms?.length ? ['platforms:', ...config.platforms.map((name) => `  - ${name}`)] : []),
    'areas:',
    ...config.areas.map((area) => `  - ${area}`),
    'modules:',
    ...Object.entries(config.modules || {}).flatMap(([key, value]) => [
      ...(config.moduleGuesses?.[key] === value ? [`  ${moduleGuess(key, value)}`] : []),
      `  ${key}: ${JSON.stringify(value)}`,
    ]),
    'review:',
    `  maxAutoRuns: ${maxAutoRuns}`,
    '# [estimate] values from the Level-Up spec. Tune them for your team.',
    'limits:',
    ...Object.entries(limitsOf(config)).map(([key, value]) => `  ${key}: ${value} # ${LIMIT_NOTES[key]}`),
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
