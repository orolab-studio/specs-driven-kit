import fs from 'node:fs';
import path from 'node:path';
import { packageRoot, WORKSPACE } from './constants.js';
import { renderDevcontainer, renderFirewallAllow } from './devcontainer.js';
import { mcpRel } from './layout.js';
import { ALL_LEVELS, levelsOf } from './levels.js';
import { devcontainerDisabled, readRemoved } from './prune.js';

// Modules: optional ones are off unless the user picks them; level ones come with their level. Setup prompts,
// flags, the plan, pruning, `sdk check`, doctor, and `sdk add|remove|modules`
// all read this registry. A new module only needs an entry here plus templates.
//
// Entry shape:
//   id, label, description
//   files(ctx)        -> [{ rel, content, executable? }] written when the module is on
//   touches           -> settings or permission entries the module adds (docs only today)
//   check(ctx)        -> [{ id, ok, path, detail }] when on; offCheckIds get "n/a" when off
//   doctor(ctx)       -> lines for `sdk doctor` when on; offDoctor lines when off
//   readFiles(ctx)    -> files `sdk check` scans for placeholders and secrets when on
//   flag              -> extra CLI spelling, for example --mcp db|none

function template(rel) {
  return fs.readFileSync(path.join(packageRoot, 'templates', rel), 'utf8');
}

function read(dir, rel) {
  try {
    return fs.readFileSync(path.join(dir, rel), 'utf8');
  } catch {
    return '';
  }
}

function item(id, ok, rel, detail) {
  return { id, ok: Boolean(ok), path: rel || '', detail: detail || '' };
}

const DEV = '.devcontainer/devcontainer.json';
const FIREWALL = '.devcontainer/init-firewall.sh';
const ALLOW = '.devcontainer/firewall-allow.txt';

const CONTEXT7 = 'https://mcp.context7.com/mcp';

// L2 MCP config: Context7 (library docs, read-only, no key) for every tool, plus the read-only
// database server when the mcp-db module is on. Claude needs "type": "http" for a URL server.
function mcpConfig(tool, components) {
  const servers = { context7: tool === 'claude' ? { type: 'http', url: CONTEXT7 } : { url: CONTEXT7 } };
  if (components.includes('mcp-db')) servers['database-readonly'] = JSON.parse(template('mcp/mcp.json')).mcpServers['database-readonly'];
  return `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
}

// Entries with `level` follow that level. The devcontainer has an independent owner opt-out.
export const MODULES = [
  {
    id: 'mcp',
    level: 2,
    label: 'MCP: least-privilege config (Context7 docs)',
    description: 'L2: an MCP config for each selected tool with Context7 (read-only docs, no key). Codex uses `codex mcp`.',
    touches: ['.mcp.json (Claude)', '.cursor/mcp.json (Cursor)', '.kiro/settings/mcp.json (Kiro)'],
    files: (ctx) => ctx.tools.filter((tool) => mcpRel(tool)).map((tool) => ({ rel: mcpRel(tool), content: mcpConfig(tool, ctx.components || []) })),
    readFiles: (ctx) => ctx.tools.map((tool) => mcpRel(tool)).filter(Boolean),
    offCheckIds: ['mcp'],
    check: (ctx) => {
      const files = ctx.tools.map((tool) => mcpRel(tool)).filter(Boolean);
      const ok = ctx.tools.every((tool) => {
        const rel = mcpRel(tool);
        if (!rel) return ctx.playbook.includes('codex mcp');
        return read(ctx.dir, rel).includes('mcpServers');
      });
      return [item('mcp', ok, files[0] || `${WORKSPACE}/PLAYBOOK.md`)];
    },
  },
  {
    id: 'mcp-db',
    label: 'MCP: read-only database server',
    description: 'Adds a read-only database server to the L2 MCP config. Add it only when a task needs the data (Level-Up L2).',
    touches: ['database-readonly in the MCP config'],
    flag: { name: 'mcp', values: { db: true, none: false } },
    files: () => [],
    offCheckIds: [],
    check: () => [],
  },
  {
    id: 'devcontainer',
    level: 2,
    label: 'Devcontainer: sandbox on the CI image with an opt-in egress firewall',
    description: 'L2: .devcontainer/ with the CI image and install command for your stack, Claude Code when selected, and a firewall (off until SDK_FIREWALL=1) limited to the hosts in firewall-allow.txt.',
    touches: ['.devcontainer/devcontainer.json', '.devcontainer/init-firewall.sh', '.devcontainer/firewall-allow.txt'],
    files: (ctx) => [
      { rel: DEV, content: renderDevcontainer(ctx.sandbox, ctx.tools) },
      { rel: FIREWALL, content: template('devcontainer/init-firewall.sh'), executable: true },
      { rel: ALLOW, content: renderFirewallAllow(ctx.sandbox) },
    ],
    readFiles: () => [DEV],
    offCheckIds: ['devcontainer', 'firewall', 'ssh-agent'],
    check: (ctx) => {
      const own = ctx.theirs('devcontainer');
      const devRel = own || DEV;
      const dev = read(ctx.dir, devRel);
      const firewall = read(ctx.dir, FIREWALL);
      const sshOptIn = ctx.config.sshAgent === 'opt-in' || dev.includes('ssh-agent: opt-in');
      const sshOn = dev.includes('SSH_AUTH_SOCK');
      const firewallOn = /"SDK_FIREWALL"\s*:\s*"1"/.test(dev);
      return [
        own
          ? item('devcontainer', /"image"|"build"|dockerComposeFile/.test(dev), own, 'yours (keep-theirs)')
          : item(
              'devcontainer',
              dev.includes('"image"') && dev.includes('workspaceFolder') && firewall.includes('SDK_FIREWALL') && firewall.includes('iptables') && (!sshOn || sshOptIn),
              DEV,
            ),
        item('firewall', true, devRel, firewallOn ? 'SDK_FIREWALL=1' : 'warn: firewall off (set SDK_FIREWALL=1)'),
        item('ssh-agent', !sshOn || sshOptIn, devRel, sshOn ? 'opt-in' : 'off'),
      ];
    },
    doctor: (ctx) => {
      const dev = read(ctx.dir, DEV);
      return [`firewall: ${/"SDK_FIREWALL"\s*:\s*"1"/.test(dev) ? 'on' : 'off'}`, `ssh-agent: ${dev.includes('SSH_AUTH_SOCK') ? 'opt-in' : 'off'}`];
    },
    offDoctor: ['firewall: n/a (L2 off)', 'ssh-agent: n/a (L2 off)'],
  },
];

export const MODULE_IDS = MODULES.map((entry) => entry.id);
// Modules the user picks. The others come with their level.
export const OPTIONAL_IDS = MODULES.filter((entry) => !entry.level).map((entry) => entry.id);

// Modules in force: optional ones the user picked plus the ones of levels that are on.
export function activeModules(components = [], levels = ALL_LEVELS, removed = []) {
  return MODULES.filter((entry) => (entry.level ? levels.includes(entry.level) : components.includes(entry.id)))
    .filter(({ id }) => id !== 'devcontainer' || !devcontainerDisabled(removed)).map((entry) => entry.id);
}

export function moduleById(id) {
  return MODULES.find((entry) => entry.id === id) || null;
}

export function parseModuleList(value) {
  const list = [...new Set(String(value || '').split(',').map((part) => part.trim()).filter(Boolean))];
  for (const id of list) {
    const entry = moduleById(id);
    if (!entry) throw new Error(`Unknown module: ${id}. Available: ${OPTIONAL_IDS.join(', ')}.`);
  }
  return list;
}

// Modules on in this repo. Order follows the registry.
export function enabledModules(config, dir) {
  const list = Array.isArray(config?.components) ? config.components : [];
  return activeModules(list, levelsOf(config) || ALL_LEVELS, dir ? readRemoved(dir) : []);
}

// The optional modules saved in config (components:).
export function pickedModules(config) {
  const list = Array.isArray(config?.components) ? config.components : [];
  return OPTIONAL_IDS.filter((id) => list.includes(id));
}

// Turn flags into a change set: { add: [...], remove: [...] }.
export function moduleFlags(flags) {
  const add = new Set(flags.with ? parseModuleList(flags.with) : []);
  const remove = new Set(flags.without ? parseModuleList(flags.without) : []);
  for (const entry of MODULES) {
    if (flags[entry.id] === true) add.add(entry.id);
    if (flags[`no-${entry.id}`]) remove.add(entry.id);
    if (entry.flag && typeof flags[entry.flag.name] === 'string') {
      const value = flags[entry.flag.name];
      if (!(value in entry.flag.values)) throw new Error(`Unsupported --${entry.flag.name}: ${value}. Choose ${Object.keys(entry.flag.values).join(' or ')}.`);
      if (entry.flag.values[value]) add.add(entry.id);
      else remove.add(entry.id);
    }
  }
  for (const id of add) if (remove.has(id)) throw new Error(`--${id} and --no-${id} both given.`);
  // A level module (mcp, devcontainer) comes with its level: asking for it turns that level on.
  const levels = [...add].map((id) => moduleById(id).level).filter(Boolean);
  for (const id of remove) {
    const level = moduleById(id).level;
    if (level && id !== 'devcontainer') throw new Error(`${id} is part of L${level}. Remove it with: bash scripts/sdk level remove ${level}`);
  }
  return { add: [...add], remove: [...remove], levels, given: add.size + remove.size > 0 };
}

export function applyModuleChange(current, change) {
  const next = new Set(current);
  for (const id of change.add) next.add(id);
  for (const id of change.remove) next.delete(id);
  return OPTIONAL_IDS.filter((id) => next.has(id));
}

export function moduleFiles(ids, ctx) {
  return ids.flatMap((id) => moduleById(id).files(ctx));
}

export function moduleChecks(enabled, ctx) {
  const items = [];
  for (const entry of MODULES) {
    if (enabled.includes(entry.id)) items.push(...entry.check(ctx));
    else for (const id of entry.offCheckIds || []) items.push(item(id, true, '', entry.level ? `n/a (L${entry.level} is off. Add: bash scripts/sdk level add ${entry.level})` : `n/a (${entry.id} off; add: bash scripts/sdk add ${entry.id})`));
  }
  return items;
}

export function moduleReadFiles(enabled, ctx) {
  return enabled.flatMap((id) => moduleById(id).readFiles?.(ctx) || []);
}

export function moduleDoctorLines(enabled, ctx) {
  return MODULES.flatMap((entry) => (enabled.includes(entry.id) ? entry.doctor?.(ctx) || [] : entry.offDoctor || []));
}
