import { MODULES } from './modules.js';

const BOOLEAN_FLAGS = new Set(['yes', 'force', 'dry-run', 'help', 'version', 'json', 'trace', 'prune', 'verbose', 'no-prune', 'exact', 'hotfix', 'plan', 'apply', 'finish', 'review']);

// Each optional module gets --<id> and --no-<id>; a module with its own value flag (--mcp db|none) gets that instead of --<id>.
const VALUE_NAMES = new Set(MODULES.filter((entry) => entry.flag).map((entry) => entry.flag.name));
for (const entry of MODULES) {
  if (!entry.flag && !VALUE_NAMES.has(entry.id)) BOOLEAN_FLAGS.add(entry.id);
  BOOLEAN_FLAGS.add(`no-${entry.id}`);
}

const VALUE_FLAGS = new Set(['tool', 'platform', 'levels', 'with', 'without', 'decide', ...MODULES.filter((entry) => entry.flag).map((entry) => entry.flag.name), 'areas', 'dir', 'capability', 'module-paths', 'owner', 'files', 'req', 'approve-levels', 'verify', 'reason']);

const MULTI_FLAGS = new Set(['capability']);

export function parseArgs(argv) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-h' || token === '--help') {
      flags.help = true;
      continue;
    }
    if (token === '-v') {
      flags.version = true;
      continue;
    }
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const key = token.slice(2);
    if (!BOOLEAN_FLAGS.has(key) && !VALUE_FLAGS.has(key)) {
      throw new UsageError(`Unknown flag: --${key}`);
    }
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new UsageError(`Missing value for --${key}`);
    }
    i += 1;
    if (MULTI_FLAGS.has(key)) {
      if (!Array.isArray(flags[key])) flags[key] = [];
      flags[key].push(next);
    } else {
      flags[key] = next;
    }
  }
  return { flags, positionals };
}

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.code = 2;
  }
}
