import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { stdin } from 'node:process';
import { mergeCanonical } from './canonical-merge.js';
import { UsageError, parseArgs } from './args.js';
import { canAccept, evaluate } from './check.js';
import { readConfig, selectedTools } from './config.js';
import { AREAS, LABELS, PLATFORMS, TOOLS, TOOL_LABELS, packageRoot } from './constants.js';
import { MODULES, MODULE_IDS, OPTIONAL_IDS, applyModuleChange, enabledModules, moduleById, moduleFlags, pickedModules } from './modules.js';
import { writeFeatureMap } from './feature-map.js';
import { fillValues } from './fill.js';
import { createFix, formatFix } from './fix.js';
import { KeyReader, multiSelect } from './select.js';
import { ALL_LEVELS, DEFAULT_LEVELS, LEVELS, closeLevels, dropLevels, formatLevels, levelsOf, parseLevels } from './levels.js';
import { approveInitLevels, endInit, initPhase, runInit, startInit, verifyInitCommand } from './init.js';
import { runDoctor } from './doctor.js';
import { parseTools } from './layout.js';
import { openDraft } from './github.js';
import { applyPlan, installGitHooks, linkCodexPrompts, migrateRootSkills, parseAreas, parseModulePaths, planInit } from './scaffold.js';
import { detectDevcontainer, fillDevcontainerPlaceholders } from './devcontainer.js';
import { DEVCONTAINER_FILES, devcontainerDisabled, pruneUnselected, readCanonical, readRemoved, recordAccepted, recordCanonical, recordManifest, removeOwnedPaths, restoreOwnedPaths } from './prune.js';
import { auditRepo, formatAudit, moveReplacedFiles, outdatedPaths } from './audit.js';
import { clearPending, decide, effectiveChoice, pendingOverlaps, writePending } from './overlaps.js';
import { detectPlatforms, detectTools, platformsFromAreas } from './stack.js';
import { formatReviewBaseline, reviewBaseline } from './review-baseline.js';
import { renderStatus } from './status.js';
import { applyValidatedRuleset } from './ruleset.js';
import { applyChange, archiveChange, createChange, listChangeIds, validateChange, validateWorkspace } from './workspace.js';

const ALIASES = {
  setup: 'setup',
  audit: 'audit',
  add: 'add',
  remove: 'remove',
  accept: 'accept',
  unaccept: 'unaccept',
  modules: 'modules',
  decide: 'decide',
  init: 'setup',
  fill: 'fill',
  map: 'map',
  ruleset: 'ruleset',
  doctor: 'doctor',
  check: 'check',
  phase: 'phase',
  draft: 'draft',
  change: 'change',
  fix: 'fix',
  level: 'level',
  validate: 'validate',
  apply: 'apply',
  archive: 'archive',
  status: 'status',
  help: 'help',
};

function helpText() {
  return [
    'npx @orolab/specs-driven-kit@latest [--tool claude,cursor,codex,kiro] [--platform frontend,backend,fullstack,mobile] [--levels 1,2,3,...] [--mcp none|db] [--devcontainer (turns on L2)] [--with ids] [--without ids] [--force] [--verbose]',
    '  Install or update the kit in this project. Files of tools and platforms you did not select are removed when unedited.',
    '  --exact: use exactly the --tool list (drop other tools). --no-prune: keep files of unselected tools and platforms.',
    '  --yes: no questions. --dry-run: print the plan. --json: machine output. --dir <path>: target repo.',
    '  --owner <login>, --module-paths web=apps/web,..., --decide id=choice,... (settle file overlaps now instead of in /sdk:init).',
    '  --levels 1,2,3: adoption levels L1-L8 to install (default L1-L5; L1 is always on; installs without levels keep all eight).',
    'bash scripts/sdk level [add 6,8 | remove 4 | set 1,2,3]   Show the levels (on/off, what each adds), or change them (removing deletes unedited files).',
    'bash scripts/sdk status   Active change, phase, and the next step.',
    'bash scripts/sdk check [<id>] [--trace] [--prune] [--json]   Check the repo, the plan, and the gates.',
    'bash scripts/sdk doctor [--tool LIST]   Check the tools on this machine.',
    'bash scripts/sdk modules | add <id> | remove <id>   List, add, or remove modules. Devcontainer can be removed without turning off L2.',
    'bash scripts/sdk remove <path|agent-review|devcontainer>   Record an owner opt-out and remove only unchanged kit-owned files.',
    'bash scripts/sdk accept <check-id> --reason "..." | unaccept <check-id>   Record or clear an owner exception for a non-security check.',
    'bash scripts/sdk ruleset   Apply the GitHub ruleset (L5) as an owner, after CI checks and the integration branch are verified. Safe to re-run.',
    'bash scripts/sdk audit [--json]   List what the repo has against what the kit adds, and files that do the same job.',
    'bash scripts/sdk decide ID=keep-theirs|replace|keep-both ...   Record the owner\'s choice for an overlap.',
    'bash scripts/sdk fix "<bug>" | - (stdin) [--files a,b] [--req REQ-x] [--hotfix]   Find the requirement a bug came from and open a tier-0 fix change.',
    'bash scripts/sdk init --plan|--apply|--finish   Inspect, reconcile, and verify the installed kit without staging or changing GitHub settings.',
    'bash scripts/sdk fill KEY=VALUE ...   Fill blank/unchanged setup guesses (used by /sdk:init).',
    'sdk --version | --help',
    '',
    'In the agent chat, type /sdk',
  ].join('\n');
}

function distance(left, right) {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let prev = i - 1;
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const next = left[i - 1] === right[j - 1] ? prev : Math.min(prev, row[j], row[j - 1]) + 1;
      prev = row[j];
      row[j] = next;
    }
  }
  return row[right.length];
}

function suggestCommand(command) {
  let best = 'check';
  let score = 99;
  for (const name of ['setup', 'check', 'fill']) {
    const next = distance(command, name);
    if (next < score) {
      score = next;
      best = name;
    }
  }
  return best;
}

function emit(stdout, flags, payload, text) {
  if (flags.json) stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  else if (text) stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

const ID_COMMANDS = new Set(['change', 'validate', 'apply', 'archive', 'draft']);

function resolveWorkdir(flags, rest, cwd, command) {
  const positionals = [...rest];
  if (['remove', 'accept', 'unaccept'].includes(command)) return { dir: path.resolve(cwd, flags.dir || '.'), positionals };
  if (flags.dir) return { dir: path.resolve(cwd, flags.dir), positionals };
  if (positionals.length) {
    const last = positionals[positionals.length - 1];
    // Assignment values belong to fill even when a shell argument contains slashes or spaces.
    if (command === 'fill' && last.includes('=')) return { dir: cwd, positionals };
    // An id like "a/b" is a bad id, not a missing directory: let the command say so.
    if (ID_COMMANDS.has(command) && last !== '.' && last !== '..' && !fs.existsSync(path.resolve(cwd, last))) return { dir: cwd, positionals };
    if (last === '.' || last === '..' || last.includes('/') || last.startsWith('.')) {
      positionals.pop();
      return { dir: path.resolve(cwd, last), positionals };
    }
  }
  return { dir: cwd, positionals };
}

async function ask(question) {
  const readline = await import('node:readline/promises');
  const rl = readline.createInterface({ input: stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function onlyChange(dir) {
  const ids = listChangeIds(dir);
  if (ids.length === 1) return ids[0];
  if (!ids.length) throw new UsageError('No open change.');
  throw new UsageError(`Pass an id. Open changes: ${ids.join(', ')}`);
}

function formatCheck(result) {
  const lines = result.items.map((entry) => {
    const flag = entry.skipped ? 'SKIP' : entry.accepted ? 'ACCEPTED' : entry.detail?.startsWith('warn:') ? 'WARN' : entry.ok ? 'PASS' : 'MISS';
    const detail = [entry.detail, entry.accepted ? `(owner accepted MISS: ${entry.accepted})` : ''].filter(Boolean).join(' ');
    return `${flag} ${entry.id} ${entry.path} ${detail}`.trim();
  });
  const missing = result.items.filter((entry) => !entry.ok && !entry.accepted).length;
  const accepted = result.items.filter((entry) => entry.accepted).length;
  lines.push(`RESULT missing=${missing}${accepted ? ` accepted=${accepted}` : ''}`);
  return lines.join('\n');
}

// Labels a level uses: plan-approved L3, hotfix and lint-config-approved L5, tests-approved L6, agent-ready L8.
const LABEL_LEVELS = { 'plan-approved': 3, 'tests-approved': 6, hotfix: 5, 'lint-config-approved': 5, 'agent-ready': 8 };

export function labelsFor(tool, levels = ALL_LEVELS) {
  const all = [...LABELS, [`${tool}-review`, '5319E7', 'Run an extra agent review']];
  return all.filter(([name]) => {
    const need = name === `${tool}-review` ? 5 : LABEL_LEVELS[name];
    return !need || levels.includes(need);
  });
}

function ensureLabels(dir, tool, stdout, levels) {
  if (process.env.SDK_SKIP_GH === '1') return;
  const auth = spawnSync('gh', ['auth', 'status'], { cwd: dir, encoding: 'utf8', timeout: 5000 });
  if (auth.status !== 0) {
    stdout.write('Labels not created. Run gh auth login, then run setup again.\n');
    return;
  }
  const labels = labelsFor(tool, levels);
  let made = 0;
  for (const [name, color, description] of labels) {
    const result = spawnSync('gh', ['label', 'create', name, '--color', color, '--description', description, '--force'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 8000,
    });
    if (result.status === 0) made += 1;
  }
  stdout.write(made === labels.length ? `Labels ready: ${labels.map(([name]) => name).join(', ')}\n` : `Labels: ${made}/${labels.length} created. Check gh access to this repo.\n`);
}

function detectOwner(dir) {
  const gh = spawnSync('gh', ['api', 'user', '--jq', '.login'], { cwd: dir, encoding: 'utf8', timeout: 4000 });
  const login = (gh.stdout || '').trim();
  if (gh.status === 0 && /^[A-Za-z0-9-]+$/.test(login)) return login;
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8' });
  const match = (remote.stdout || '').match(/github\.com[:/]([^/]+)\//);
  return match && !match[1].includes('<') ? match[1] : '';
}

// Idempotent: GET the repo rulesets first and skip when one with the same name exists.
function applyRuleset(dir) {
  const config = readConfig(dir);
  if (!config || !config.owner || String(config.owner).includes('<')) {
    return 'Ruleset not applied: owner not set. Fix: set owner: in specs-driven/config.yaml, then bash scripts/sdk ruleset';
  }
  const file = path.join(dir, 'specs-driven', 'ruleset.json');
  if (!fs.existsSync(file)) return 'Ruleset not applied: specs-driven/ruleset.json is missing. Fix: sdk setup';
  return applyValidatedRuleset(dir, JSON.parse(fs.readFileSync(file, 'utf8')));

}


const TOOL_ORDER = ['claude', 'cursor', 'codex', 'kiro'];
const CREATED = new Set(['create', 'link', 'copy', 'move', 'would-create', 'would-link', 'would-move']);
const MERGED = new Set(['merge', 'append', 'update', 'overwrite', 'unlink', 'remove', 'would-append', 'would-update', 'would-overwrite', 'would-unlink']);

export function parsePlatforms(value) {
  const list = [...new Set(String(value || '').split(',').map((item) => item.trim()).filter(Boolean))];
  if (!list.length) throw new UsageError('Missing --platform frontend|backend|fullstack|mobile');
  for (const name of list) {
    if (!PLATFORMS[name]) throw new UsageError(`Unsupported platform: ${name}. Choose frontend, backend, fullstack, or mobile.`);
  }
  return list;
}

export function areasFor(platforms) {
  return [...new Set(platforms.flatMap((name) => PLATFORMS[name].areas))];
}

function summarize(results, verbose) {
  const counts = { created: 0, merged: 0, skipped: 0, removed: 0, kept: 0 };
  const lines = [];
  for (const item of results) {
    if (item.action === 'prune' || item.action === 'would-prune') counts.removed += 1;
    else if (item.action === 'kept') counts.kept += 1;
    else if (CREATED.has(item.action)) counts.created += 1;
    else if (MERGED.has(item.action)) counts.merged += 1;
    else counts.skipped += 1;
    if (verbose || item.note) lines.push(`${item.action} ${item.path}${item.note ? ` (${item.note})` : ''}`);
  }
  const pruned = counts.removed || counts.kept ? `, ${counts.removed} removed${counts.kept ? `, ${counts.kept} kept (edited, not selected)` : ''}` : '';
  lines.push(`${counts.created} created, ${counts.merged} merged, ${counts.skipped} skipped${pruned}${verbose ? '' : ' (--verbose lists files)'}`);
  return lines.join('\n');
}

function kitVersion() {
  return JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
}

async function setup({ flags, dir, stdout, stderr, isTTY, stdin: input }) {
  const config = readConfig(dir);
  const savedTools = selectedTools(config);
  const detectedTools = detectTools(dir);
  let tools;
  let platforms;
  try {
    tools = flags.tool ? parseTools(flags.tool) : null;
  } catch (error) {
    throw new UsageError(error.message);
  }
  platforms = flags.platform ? parsePlatforms(flags.platform) : null;
  let change;
  try {
    change = moduleFlags(flags);
  } catch (error) {
    throw new UsageError(error.message);
  }
  let components = change.given ? applyModuleChange(pickedModules(config), change) : null;
  let levels = null;
  if (flags.levels !== undefined) {
    levels = parseLevels(flags.levels);
    if (!levels) throw new UsageError(`Invalid --levels ${flags.levels}. Use numbers 1-8, for example 1,2,3.\nList: bash scripts/sdk level`);
  }
  if (change.levels.length) {
    const base = levels || levelsOf(config) || DEFAULT_LEVELS;
    const closed = closeLevels([...base, ...change.levels]);
    if (closed.levels.length !== base.length) stdout.write(`${closed.notes[0] || `L${change.levels[0]} turned on`} (requested module)\n`);
    levels = closed.levels;
  }
  // Saved levels; an install without any predates levels and keeps all eight. New installs: L1-L5.
  const defaultLevels = levelsOf(config) || DEFAULT_LEVELS;
  const defaultTools = savedTools.length ? savedTools : detectedTools.length ? detectedTools : ['claude'];
  const defaultPlatforms = config?.platforms?.length
    ? config.platforms
    : config?.areas?.length
      ? platformsFromAreas(config.areas)
      : detectPlatforms(dir);
  // On a terminal, ask whatever the flags did not answer. The modules question is asked even
  // when --tool and --platform are given (saved modules are preselected); only a module flag
  // (--mcp, --devcontainer, --with, --without, --no-<id>) or --yes/--json skips it.
  const interactive = isTTY && !flags.yes && !flags.json && (!tools || (!platforms && !flags.areas) || !components || !levels);
  const askedTools = interactive && !tools;
  if (interactive) {
    stdout.write(`specs-driven-kit ${kitVersion()} setup\n`);
    const keys = new KeyReader(input);
    try {
      if (!tools) {
        const picked = await multiSelect({
          title: 'Tool',
          options: TOOL_ORDER.map((value) => ({ value, label: TOOL_LABELS[value] })),
          selected: defaultTools,
          keys,
          output: stdout,
        });
        if (!picked) return abort(stderr);
        const primary = [...savedTools, ...detectedTools].find((name) => picked.includes(name));
        tools = primary ? [primary, ...picked.filter((name) => name !== primary)] : picked;
      }
      if (!platforms && !flags.areas) {
        platforms = await multiSelect({
          title: 'Platform',
          options: Object.entries(PLATFORMS).map(([value, item]) => ({ value, label: item.label })),
          selected: defaultPlatforms,
          keys,
          output: stdout,
        });
        if (!platforms) return abort(stderr);
      }
      if (!components) {
        // Optional modules: nothing is selected by default. Enter with none picked is fine.
        components = await multiSelect({
          title: 'Optional modules (none by default)',
          options: MODULES.filter((entry) => !entry.level).map((entry) => ({ value: entry.id, label: entry.label })),
          selected: pickedModules(config),
          keys,
          output: stdout,
          allowEmpty: true,
        });
        if (!components) return abort(stderr);
      }
      if (!levels) {
        levels = await multiSelect({
          title: 'Level-Up levels (cumulative: a level adds the ones below it)',
          options: LEVELS.map((entry) => ({ value: entry.level, label: `L${entry.level} ${entry.name}: ${entry.capability}` })),
          selected: defaultLevels,
          keys,
          output: stdout,
        });
        if (!levels) return abort(stderr);
      }
    } finally {
      keys.close();
    }
  }
  // L1 is core and some levels need another: add them and say so on one line.
  const closed = closeLevels(levels || defaultLevels);
  levels = closed.levels;
  const levelLine = `Levels: ${levels.map((level) => `L${level}`).join(' ')}${closed.notes.length ? `. ${closed.notes.join('; ')}` : ''}`;
  const exactTools = askedTools || Boolean(flags.exact);
  tools = tools || defaultTools;
  const areas = flags.areas && !platforms ? parseAreas(flags.areas) : areasFor(platforms || defaultPlatforms);
  if (!platforms && !flags.areas) platforms = defaultPlatforms;
  const tool = !exactTools && !flags.force && savedTools.length ? savedTools[0] : tools[0];
  const dryRun = Boolean(flags['dry-run']);
  const removals = change.remove.includes('devcontainer') ? removeOwnedPaths(dir, ['devcontainer'], { dryRun }) : [];
  if (change.add.includes('devcontainer') && !dryRun && DEVCONTAINER_FILES.some((rel) => readRemoved(dir).includes(rel))) {
    restoreOwnedPaths(dir, DEVCONTAINER_FILES);
  }
  const currentRemoved = readRemoved(dir);
  const removed = change.add.includes('devcontainer') ? currentRemoved.filter((rel) => !DEVCONTAINER_FILES.includes(rel))
    : change.remove.includes('devcontainer') ? [...new Set([...currentRemoved, ...DEVCONTAINER_FILES])] : currentRemoved;
  const migrated = migrateRootSkills(dir, tool, { dryRun });
  const planOptions = {
    tool,
    tools,
    exactTools,
    platforms: platforms || platformsFromAreas(areas),
    areas,
    exactAreas: true,
    modules: parseModulePaths(flags['module-paths']),
    owner: flags.owner || detectOwner(dir),
    force: Boolean(flags.force),
    components: components || pickedModules(config),
    levels,
    removed,
  };
  // Opt-in: settle overlaps at setup time (CI, scripts). Otherwise setup never asks; /sdk:init does.
  if (flags.decide && !dryRun) {
    const pairs = String(flags.decide).split(',').map((pair) => pair.trim()).filter(Boolean);
    let decisions;
    try {
      decisions = decide(dir, pairs, planOptions.components, levels);
    } catch (error) {
      throw new UsageError(error.message);
    }
    recordCanonical(dir, decisions);
  }
  const planResult = planInit(dir, planOptions);
  const { plan, hint, config: planned } = planResult;
  // Outdated kit files that nobody edited are updated in place.
  const audited = await auditRepo(dir, planOptions, planResult);
  const outdated = outdatedPaths(audited);
  for (const item of plan) if (outdated.has(item.rel)) item.refresh = true;
  // The selection is final here: drop kit files of tools and platforms that are not in it.
  const pruned = flags['no-prune']
    ? []
    : pruneUnselected(
        dir,
        plan,
        (primary) =>
          planInit(dir, {
            ...planOptions,
            tool: primary,
            tools: [primary, ...TOOLS.filter((name) => name !== primary)],
            exactTools: true,
            areas: Object.keys(AREAS),
            components: MODULE_IDS,
            levels: ALL_LEVELS,
            removed: [],
            platforms: planned.platforms || [],
            modules: planned.modules,
            owner: planned.owner,
          }).plan,
        { dryRun },
      );
  const replaced = moveReplacedFiles(dir, readCanonical(dir), { dryRun });
  const results = [...removals, ...migrated, ...pruned, ...replaced, ...(await applyPlan(plan, { force: Boolean(flags.force), dryRun }))];
  if (!dryRun) {
    fillOwner(dir, readConfig(dir)?.owner);
    if (!devcontainerDisabled(removed) && !removed.includes(DEVCONTAINER_FILES[0]) && levels.includes(2)) {
      fillDevcontainerPlaceholders(dir, detectDevcontainer(dir, { platforms: planned.platforms || platformsFromAreas(areas), tools: planned.tools }));
    }
    recordManifest(dir, plan);
  }
  const hookChoice = effectiveChoice(dir, 'hooks', planOptions.components, levels);
  const hookNote = !levels.includes(5)
    ? 'Git hooks: none (L5 is off; add: bash scripts/sdk level add 5).'
    : hookChoice?.choice === 'keep-theirs'
    ? hookChoice.pending
      ? 'Git hooks: left yours alone (hooks decision pending; /sdk:init asks).'
      : 'Git hooks: yours are canonical (hooks=keep-theirs). Call scripts/pre-commit.sh and scripts/ci-gates.sh test from them.'
    : installGitHooks(dir, { dryRun });
  const pending = pendingOverlaps(dir, planOptions.components, levels);
  if (!dryRun) writePending(dir, pending);
  if (flags.json) {
    emit(stdout, flags, { ok: true, tool, levels, notes: closed.notes, hint, hooks: hookNote, results, pending: pending.map((entry) => entry.id) }, '');
    return 0;
  }
  stdout.write(`${summarize(results, Boolean(flags.verbose))}\n${levelLine}. Change: bash scripts/sdk level\n${hookNote}\n`);
  if (pending.length) {
    stdout.write(`${pending.length} file overlap${pending.length === 1 ? '' : 's'} to settle (${pending.map((entry) => entry.id).join(', ')}): run /sdk:init in your agent. Nothing of yours was overwritten.\n`);
  }
  if (dryRun) return 0;
  const selected = selectedTools(readConfig(dir));
  await runDoctor({ tool: selected[0], tools: selected, stdout, stderr, isTTY: false, env: process.env, dir });
  if (selected.includes('codex') && isTTY && !flags.yes) {
    const linked = linkCodexPrompts(dir);
    if (linked.length) stdout.write(`Linked Codex prompts into ~/.codex/prompts: ${linked.join(', ')}\n`);
  }
  ensureLabels(dir, selected[0], stdout, levels);
  if (process.env.SDK_SKIP_GH !== '1' && (levelsOf(readConfig(dir)) || ALL_LEVELS).includes(5)) {
    stdout.write('GitHub ruleset unchanged. An owner can run bash scripts/sdk ruleset after CI is in place.\n');
  }
  stdout.write('Next: in the agent chat, type /sdk:init\n');
  return 0;
}

function fillOwner(dir, owner) {
  if (!owner || String(owner).includes('<')) return;
  for (const rel of ['.github/CODEOWNERS', 'GOVERNANCE.md', 'specs-driven/PLAYBOOK.md']) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const next = text
      .replace(/^# Replace \S+ with the GitHub login that reviews kit files\. The @ is already here\.$/m, '# The owner reviews kit, CI, agent, and lint files. Change it: npx @orolab/specs-driven-kit --owner LOGIN')
      .replaceAll('<OWNER_GITHUB>', owner)
      .replaceAll('<OWNER>', owner);
    if (next !== text) fs.writeFileSync(file, next);
  }
}

function abort(stderr) {
  stderr.write('Aborted. Nothing was written.\n');
  return 130;
}

export async function main(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const cwd = io.cwd || process.cwd();
  const isTTY = io.isTTY ?? Boolean(stdin.isTTY);
  try {
    const { flags, positionals } = parseArgs(argv);
    if (flags.version) {
      stdout.write(`${kitVersion()}\n`);
      return 0;
    }
    if (flags.help || positionals[0] === 'help') {
      stdout.write(`${helpText()}\n`);
      return 0;
    }
    const command = positionals[0] || 'setup';
    const normalized = ALIASES[command];
    if (!normalized) {
      throw new UsageError(`Unknown command: ${command}\nDid you mean: sdk ${suggestCommand(command)}`);
    }
    // A bug description may contain "/" or start with "."; it is never a directory.
    const resolved = normalized === 'fix' ? { dir: path.resolve(cwd, flags.dir || '.'), positionals: positionals.slice(1) } : resolveWorkdir(flags, positionals.slice(1), cwd, normalized);
    let { dir } = resolved;
    const rest = resolved.positionals;
    if (!fs.existsSync(dir)) throw new UsageError(`Directory not found: ${dir}`);
    // From a subfolder of a repo, work on the repo root: .github and the kit files only count there.
    if (!flags.dir && dir === cwd && !fs.existsSync(path.join(dir, 'specs-driven', 'config.yaml'))) {
      const top = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
      const root = top.status === 0 ? top.stdout.trim() : '';
      if (root && fs.realpathSync(root) !== fs.realpathSync(dir)) {
        stderr.write(`Using the repo root ${root} (you are in ${path.relative(root, dir) || '.'}). Pass --dir . to install here instead.\n`);
        dir = root;
      }
    }
    const id = rest[0];

    if (command === 'init' && Object.keys(flags).some((key) => ['apply', 'plan', 'finish', 'approve-levels', 'verify', 'review'].includes(key))) {
      const actions = ['apply', 'plan', 'finish', 'approve-levels', 'verify', 'review'].filter((key) => flags[key]);
      if (rest.length || actions.length !== 1 || Object.keys(flags).some((key) => key !== 'dir' && key !== actions[0])) {
        throw new UsageError('Use one of sdk init --plan|--apply|--review|--finish, --verify KEY=VALUE, or --approve-levels <levels>.');
      }
      if (flags['approve-levels']) {
        approveInitLevels(dir, flags['approve-levels'], stdout);
        return 0;
      }
      if (flags.review) {
        stdout.write(`${formatReviewBaseline(reviewBaseline(dir))}\n`);
        return 0;
      }
      if (flags.verify) return verifyInitCommand(dir, flags.verify, stdout, stderr);
      if (flags.finish) {
        if (initPhase(dir) !== 'init') throw new UsageError('No active init phase.');
        const code = await main(['check', '--dir', dir], { ...io, stdout, stderr, cwd: dir, isTTY: false });
        if (code === 0) {
          endInit(dir);
          stdout.write('Init ready. Review git status, then git add -A and commit using the repo format. Next: /sdk:new <id>\n');
        }
        return code;
      }
      return await runInit(dir, flags.plan ? 'plan' : 'apply', stdout, mergeCanonical);
    }

    if (normalized === 'setup') return await setup({ flags, dir, stdout, stderr, isTTY, stdin: io.stdin || stdin });

    if (normalized === 'add' || normalized === 'remove') {
      if (!rest.length) throw new UsageError(`usage: sdk ${normalized} <devcontainer|${OPTIONAL_IDS.join('|')}${normalized === 'remove' ? '|agent-review|path' : ''}> ...`);
      if (!readConfig(dir)) throw new UsageError('No specs-driven/config.yaml. Run setup first.');
      if (normalized === 'remove' && !rest.every((name) => name === 'mcp-db')) {
        let results;
        try {
          results = removeOwnedPaths(dir, rest, { dryRun: Boolean(flags['dry-run']) });
        } catch (error) {
          throw new UsageError(error.message);
        }
        emit(stdout, flags, { ok: true, results }, summarize(results, true));
        return 0;
      }
      for (const name of rest) {
        const entry = moduleById(name);
        if (!entry) throw new UsageError(`Unknown module: ${name}. Available: ${OPTIONAL_IDS.join(', ')}. List: sdk modules`);
        if (entry.level && name !== 'devcontainer') throw new UsageError(`${name} is part of L${entry.level}. Use: bash scripts/sdk level ${normalized} ${entry.level}`);
      }
      // Same path as setup, with the saved selection plus or minus these modules. remove keeps edited files.
      const key = normalized === 'add' ? 'with' : 'without';
      return await setup({ flags: { ...flags, yes: true, [key]: rest.join(',') }, dir, stdout, stderr, isTTY: false, stdin: io.stdin || stdin });
    }

    if (normalized === 'accept' || normalized === 'unaccept') {
      if (rest.length !== 1 || !/^[a-z][a-z0-9:-]*$/.test(id)) {
        throw new UsageError('usage: sdk accept <check-id> --reason "..." | sdk unaccept <check-id>');
      }
      if (!readConfig(dir)) throw new UsageError('No specs-driven/config.yaml. Run setup first.');
      if (normalized === 'unaccept') {
        if (!flags['dry-run']) recordAccepted(dir, id, null);
        emit(stdout, flags, { ok: true, id }, `${flags['dry-run'] ? 'would clear' : 'cleared'} acceptance: ${id}`);
        return 0;
      }
      const reason = flags.reason?.trim();
      if (!reason || reason.length > 500 || /[\p{Cc}\p{Cf}]/u.test(reason)) throw new UsageError('Give a one-line --reason (1–500 characters).');
      const failed = evaluate(dir, { includeAccepted: false }).items.filter((entry) => entry.id === id && !entry.ok);
      if (failed.length !== 1 || !canAccept(failed[0])) {
        throw new UsageError(`No eligible MISS for ${id}. Security/workspace gates cannot be accepted. Run: bash scripts/sdk check`);
      }
      const { path: rel, detail } = failed[0];
      if (!flags['dry-run']) recordAccepted(dir, id, { path: rel, detail, reason });
      emit(stdout, flags, { ok: true, id, reason }, `${flags['dry-run'] ? 'would accept' : 'accepted'} ${id}: ${reason}`);
      return 0;
    }

    if (normalized === 'level') {
      const config = readConfig(dir);
      const current = levelsOf(config);
      if (!id) {
        emit(stdout, flags, { ok: true, on: current, levels: LEVELS }, formatLevels(current));
        return 0;
      }
      if (!['add', 'remove', 'set'].includes(id)) throw new UsageError('usage: sdk level [add <levels> | remove <levels> | set <levels>], for example: sdk level add 6,8');
      const given = parseLevels(rest[1]);
      if (!given) throw new UsageError(`Give levels 1-8, for example: sdk level ${id} 6,8`);
      if (!config) throw new UsageError('No specs-driven/config.yaml. Run setup first.');
      let next = given;
      if (id === 'add') next = [...current, ...given];
      if (id === 'remove') {
        if (given.includes(1)) throw new UsageError('L1 is the core and stays on.');
        const dropped = dropLevels(current, given);
        next = dropped.levels;
        if (dropped.extra.length) stdout.write(`${dropped.extra.map((level) => `L${level}`).join(', ')} also removed: levels are cumulative, so they need L${Math.min(...given)}\n`);
      }
      // Same path as setup with the saved selection and the new levels. Removing keeps edited files.
      return await setup({ flags: { ...flags, yes: true, levels: next.join(',') }, dir, stdout, stderr, isTTY: false, stdin: io.stdin || stdin });
    }

    if (normalized === 'modules') {
      const enabled = enabledModules(readConfig(dir), dir);
      const list = MODULES.map((entry) => ({ id: entry.id, on: enabled.includes(entry.id), level: entry.level || null, label: entry.label, description: entry.description, files: entry.touches }));
      const how = (entry) => (entry.level && entry.id !== 'devcontainer' ? `part of L${entry.level} (bash scripts/sdk level)` : entry.on ? `remove: bash scripts/sdk remove ${entry.id}` : `add: bash scripts/sdk add ${entry.id}`);
      emit(stdout, flags, { ok: true, modules: list }, list.map((entry) => `${entry.on ? '[on] ' : '[off]'} ${entry.id}  ${entry.label}\n      ${entry.description}\n      files: ${entry.files.join(', ')}\n      ${how(entry)}`).join('\n'));
      return 0;
    }

    if (normalized === 'audit') {
      const config = readConfig(dir);
      const tools = flags.tool ? parseTools(flags.tool) : selectedTools(config).length ? selectedTools(config) : detectTools(dir).length ? detectTools(dir) : ['claude'];
      const platforms = flags.platform ? parsePlatforms(flags.platform) : config?.platforms?.length ? config.platforms : config?.areas?.length ? platformsFromAreas(config.areas) : detectPlatforms(dir);
      const report = await auditRepo(dir, {
        tool: tools[0],
        tools,
        exactTools: Boolean(flags.tool),
        platforms,
        areas: areasFor(platforms),
        exactAreas: true,
        owner: config?.owner || '<OWNER>',
        components: applyModuleChange(pickedModules(config), moduleFlags(flags)),
        levels: (flags.levels && parseLevels(flags.levels)) || levelsOf(config) || DEFAULT_LEVELS,
      });
      if (flags.json) stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      else stdout.write(formatAudit(report));
      return 0;
    }

    if (normalized === 'decide') {
      const decisions = decide(dir, rest);
      recordCanonical(dir, decisions);
      clearPending(dir, Object.keys(decisions));
      emit(stdout, flags, { ok: true, decisions }, Object.entries(decisions).map(([key, value]) => `${key}: ${value.choice} (${value.path})`).join('\n') || 'usage: bash scripts/sdk decide <id>=<keep-theirs|replace|keep-both> ...');
      return 0;
    }

    if (normalized === 'fill') {
      const result = fillValues(dir, rest);
      stdout.write(`${result.lines.join('\n')}\n`);
      return result.ok ? 0 : 1;
    }

    if (normalized === 'doctor') {
      const configured = readConfig(dir);
      let tools;
      try {
        tools = flags.tool ? parseTools(flags.tool) : selectedTools(configured);
      } catch (error) {
        throw new UsageError(error.message);
      }
      if (!tools.length) throw new UsageError('Missing --tool, or run sdk setup first.\nFix: sdk setup');
      return runDoctor({
        tool: tools[0],
        tools,
        stdout,
        stderr,
        isTTY,
        yes: Boolean(flags.yes),
        env: process.env,
        ask: isTTY && !flags.yes ? ask : undefined,
        dir,
      });
    }

    if (normalized === 'map') {
      writeFeatureMap(dir);
      stdout.write('updated specs-driven/feature-map.md\n');
      return 0;
    }

    if (normalized === 'ruleset') {
      stdout.write(`${applyRuleset(dir)}\n`);
      return 0;
    }

    if (normalized === 'phase') {
      const phase = id || '';
      const file = path.join(dir, '.sdk', 'phase');
      if (phase === 'init') {
        startInit(dir);
        stdout.write('phase init\n');
        return 0;
      }
      if (phase === 'ask' || phase === 'tests') {
        if (initPhase(dir) === 'init') throw new UsageError('Finish or clear init before changing phase.');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${phase}\n`);
        stdout.write(`phase ${phase}\n`);
        return 0;
      }
      if (phase && phase !== 'clear') throw new UsageError(`Unknown phase: ${phase}. Use ask, tests, init, or clear.`);
      if (initPhase(dir) === 'init') endInit(dir);
      else if (fs.existsSync(file)) fs.rmSync(file);
      stdout.write('phase clear\n');
      return 0;
    }

    if (normalized === 'draft') {
      if (!id) throw new UsageError('Missing id.\nFix: sdk draft <id>');
      const opened = openDraft(dir, id);
      stdout.write(`${opened.message}\n`);
      return opened.ok ? 0 : 1;
    }

    if (normalized === 'status') {
      stdout.write(renderStatus(dir));
      return 0;
    }

    if (normalized === 'check') {
      if (flags.prune) {
        const script = path.join(dir, 'scripts', 'ci-gates.sh');
        if (!fs.existsSync(script)) {
          stdout.write('prune: scripts/ci-gates.sh missing\n');
          return 0;
        }
        const pruned = spawnSync('bash', [script, 'prune'], { cwd: dir, encoding: 'utf8' });
        stdout.write(pruned.stdout || '');
        if (pruned.stderr) stderr.write(pruned.stderr);
        return 0;
      }
      const result = evaluate(dir);
      const lines = [formatCheck(result)];
      // AC ids in test names are a TDD gate (L5).
      const traceOn = Boolean(flags.trace) && (levelsOf(readConfig(dir)) || ALL_LEVELS).includes(6);
      let ok = result.ok;
      if (fs.existsSync(path.join(dir, 'specs-driven', 'config.yaml'))) {
        const payload = id
          ? { ok: true, results: [validateChange(dir, id, { trace: traceOn })], specErrors: [] }
          : validateWorkspace(dir, { trace: traceOn });
        if (id) payload.ok = payload.results[0].ok;
        for (const item of payload.results) {
          if (!item.ok) ok = false;
          for (const error of item.errors) lines.push(`FAIL ${item.id}: ${error}`);
        }
        for (const error of payload.specErrors) {
          ok = false;
          lines.push(`FAIL ${error}`);
        }
        if (!payload.ok) ok = false;
      }
      emit(stdout, flags, { ...result, ok }, lines.join('\n'));
      return ok ? 0 : 1;
    }

    if (normalized === 'change') {
      if (!id) throw new UsageError('Missing id. Example: specs-driven-kit change add-health --capability health');
      const created = createChange(dir, id, flags.capability || []);
      emit(stdout, flags, created, `created ${created.id}`);
      return 0;
    }

    if (normalized === 'fix') {
      // `sdk fix -` reads the report from stdin: a pasted stack trace needs no shell quoting.
      const report = rest.length === 1 && rest[0] === '-' ? fs.readFileSync(0, 'utf8') : rest.join(' ');
      const result = createFix(dir, report, {
        req: flags.req,
        files: flags.files ? flags.files.split(',').map((file) => file.trim()) : [],
        hotfix: Boolean(flags.hotfix),
        dryRun: Boolean(flags['dry-run']),
      });
      emit(stdout, flags, { ok: true, ...result, lines: undefined }, formatFix(result));
      return 0;
    }

    if (normalized === 'validate') {
      const trace = Boolean(flags.trace) && (levelsOf(readConfig(dir)) || ALL_LEVELS).includes(6);
      const payload = id
        ? { ok: true, results: [validateChange(dir, id, { trace })], specErrors: [] }
        : validateWorkspace(dir, { trace });
      if (id) payload.ok = payload.results[0].ok;
      if (flags.json) emit(stdout, flags, payload, '');
      else {
        const lines = [];
        for (const result of payload.results) {
          lines.push(`${result.id}: ${result.ok ? 'OK' : 'FAIL'}`);
          for (const error of result.errors) lines.push(`  - ${error}`);
          for (const warning of result.warnings) lines.push(`  ~ ${warning}`);
        }
        for (const error of payload.specErrors) lines.push(`- ${error}`);
        stdout.write(`${lines.join('\n')}\n`);
      }
      return payload.ok ? 0 : 1;
    }

    if (normalized === 'apply') {
      const target = id || onlyChange(dir);
      const result = applyChange(dir, target);
      emit(stdout, flags, result, [`apply ${target}`, ...result.warnings.map((warning) => `~ ${warning}`), `tasks: ${result.tasks}`].join('\n'));
      return 0;
    }

    if (normalized === 'archive') {
      const target = id || onlyChange(dir);
      const result = archiveChange(dir, target);
      emit(
        stdout,
        flags,
        { ok: true, archivedTo: path.relative(dir, result.archivedTo), specs: result.specs.map((file) => path.relative(dir, file)) },
        `archived ${path.relative(dir, result.archivedTo)}`,
      );
      return 0;
    }

    throw new UsageError(`Unknown command: ${command}\nDid you mean: sdk ${suggestCommand(command)}`);
  } catch (error) {
    if (argv.includes('--json') && error.report) {
      stdout.write(`${JSON.stringify({ ok: false, errors: error.report.errors }, null, 2)}\n`);
      return 1;
    }
    stderr.write(`${error.message}\n`);
    // Node system errors carry string codes (EACCES, ENOENT); only our own errors set a numeric exit code.
    return Number.isInteger(error.code) ? error.code : 1;
  }
}
