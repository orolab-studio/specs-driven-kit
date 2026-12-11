import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig, readConfig, writeConfig } from './config.js';
import { AREA_SKILLS, AREAS, COMMANDS, CORE_SKILLS, DEFAULT_MODULES, MARKER, TOOLS, packageRoot } from './constants.js';
import { detectDevcontainer } from './devcontainer.js';
import { OPTIONAL_IDS, activeModules, moduleFiles } from './modules.js';
import { ALL_LEVELS, fileActive, levelsOf, skillActive } from './levels.js';
import { renderFeatureMap } from './feature-map.js';
import { readCanonical, readRemoved } from './prune.js';
import { pendingOverlaps } from './overlaps.js';
import { claudeSettingsFor, codeownersFor } from './project-protection.js';
import { claudePointer, invocationHint, kiroPointer, ruleRel, skillPath, skillRoot, wrapInstruction, wrapRule } from './layout.js';
import { detectModules, detectStack, platformsFromAreas, renderCommandsEnv, validModulePath } from './stack.js';

function readTemplate(rel) {
  return fs.readFileSync(path.join(packageRoot, 'templates', rel), 'utf8');
}

function newline(text) {
  return text.endsWith('\n') ? text : `${text}\n`;
}

export function parseAreas(value) {
  if (!value) return Object.keys(AREAS);
  const areas = String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const area of areas) {
    if (!AREAS[area]) throw new Error(`Unsupported area: ${area}. Choose web, backend, db, or mobile.`);
  }
  return areas;
}

export function parseModulePaths(value) {
  const modules = {};
  if (!value) return modules;
  for (const pair of String(value).split(',')) {
    const [key, rawPath] = pair.split('=').map((item) => item.trim());
    if (!key || !rawPath || !AREAS[key]) throw new Error(`Invalid --module-paths: ${pair}`);
    if (!/^[A-Za-z0-9._/-]+$/.test(rawPath) || rawPath.startsWith('/') || rawPath.split('/').includes('..')) {
      throw new Error(`Unsafe module path: ${rawPath}`);
    }
    modules[key] = rawPath;
  }
  return modules;
}

export function skillsFor(areas, levels = ALL_LEVELS) {
  return [...new Set([...CORE_SKILLS, ...(areas || []).flatMap((area) => AREA_SKILLS[area] || [])])].filter((name) => skillActive(name, levels));
}

export function commandRel(tool, name) {
  if (tool === 'claude') return name === 'sdk' ? path.join('.claude', 'commands', 'sdk.md') : path.join('.claude', 'commands', 'sdk', `${name}.md`);
  if (tool === 'cursor') return name === 'sdk' ? path.join('.cursor', 'commands', 'sdk.md') : path.join('.cursor', 'commands', 'sdk', `${name}.md`);
  if (tool === 'codex') return name === 'sdk' ? path.join('.codex', 'prompts', 'sdk.md') : path.join('.codex', 'prompts', `sdk-${name}.md`);
  return name === 'sdk' ? path.join('.kiro', 'prompts', 'sdk.md') : path.join('.kiro', 'prompts', `sdk-${name}.md`);
}

function pushFile(plan, dir, rel, content, extra = {}) {
  plan.push({
    rel: rel.split(path.sep).join('/'),
    dest: path.join(dir, rel),
    content: newline(content),
    always: Boolean(extra.always),
    merge: extra.merge || '',
    executable: Boolean(extra.executable),
    keep: Boolean(extra.keep),
    skill: extra.skill || '',
    refresh: false,
    backup: false,
  });
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Adds the kit's settings without changing the user's: lists are unioned, a key the user
// already set (even to false) keeps their value.
function fillIn(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (Array.isArray(value)) {
      target[key] = Array.isArray(target[key]) ? [...new Set([...target[key], ...value])] : target[key] === undefined ? [...value] : target[key];
    } else if (isObject(value)) {
      if (target[key] === undefined) target[key] = {};
      if (isObject(target[key])) fillIn(target[key], value);
    } else if (target[key] === undefined) {
      target[key] = value;
    }
  }
}

function mergeClaudeSettings(existingText, incomingText, refresh = false) {
  const incoming = JSON.parse(incomingText);
  if (!existingText) return { content: `${JSON.stringify(incoming, null, 2)}\n` };
  let existing;
  try {
    existing = JSON.parse(existingText);
  } catch {
    return { skip: true, note: 'settings.json is not JSON; left unchanged' };
  }
  if (!existing.hooks || typeof existing.hooks !== 'object' || Array.isArray(existing.hooks)) existing.hooks = {};
  for (const [event, groups] of Object.entries(incoming.hooks || {})) {
    if (!Array.isArray(groups)) continue;
    const current = Array.isArray(existing.hooks[event]) ? existing.hooks[event] : [];
    for (const group of groups) {
      const commands = (group.hooks || []).map((hook) => hook.command);
      const legacy = commands.map((command) => command.replace('"${CLAUDE_PROJECT_DIR}/scripts/', 'scripts/').replace(/(scripts\/[a-z-]+\.sh)" /, '$1 '));
      for (const item of current) {
        if (!Array.isArray(item.hooks)) continue;
        const index = item.hooks.findIndex((hook) => legacy.includes(hook.command) && !commands.includes(hook.command));
        if (index >= 0) {
          item.hooks[index] = { ...item.hooks[index], command: commands[legacy.indexOf(item.hooks[index].command)] };
          if (group.matcher && item.matcher !== undefined) item.matcher = group.matcher;
        }
      }
      // Claude nests commands under `hooks`; Cursor and Codex list them flat. Re-runs must not duplicate either.
      const same = JSON.stringify(group);
      const present = current.some((item) => JSON.stringify(item) === same || (item.hooks || []).some((hook) => commands.includes(hook.command)));
      if (!present) current.push(group);
    }
    existing.hooks[event] = current;
  }
  if (incoming.version && !existing.version) existing.version = incoming.version;
  if (refresh && Array.isArray(existing.sandbox?.network?.allowedDomains) && Array.isArray(incoming.sandbox?.network?.allowedDomains)) {
    // A refresh is permitted only for unedited, manifest-backed settings.
    existing.sandbox.network.allowedDomains = incoming.sandbox.network.allowedDomains;
  }
  for (const key of ['permissions', 'sandbox']) {
    if (!incoming[key]) continue;
    if (!isObject(existing[key])) existing[key] = {};
    fillIn(existing[key], incoming[key]);
  }
  return { content: `${JSON.stringify(existing, null, 2)}\n` };
}

// Machine-local state the kit or its agents write: worktrees and their env, secrets,
// per-worktree runtime data (.local/), guard phase and label cache (.sdk/), and
// package caches used by sandboxed worktrees. Claude Code also writes a personal
// settings file that must not be committed.
const TOOL_GITIGNORE = { claude: ['.claude/settings.local.json'] };

export function gitignoreLines(tools = []) {
  const base = readTemplate('gitignore').split('\n').map((line) => line.trim()).filter(Boolean);
  return [...new Set([...base, ...tools.flatMap((tool) => TOOL_GITIGNORE[tool] || [])])];
}

function slashFor(tool, name) {
  if (tool === 'codex') return name === 'sdk' ? '/prompts:sdk' : `/prompts:sdk-${name}`;
  if (tool === 'kiro') return name === 'sdk' ? '.kiro/prompts/sdk.md' : `.kiro/prompts/sdk-${name}.md`;
  return name === 'sdk' ? '/sdk' : `/sdk:${name}`;
}

function withOwner(text, owner) {
  if (!owner || String(owner).includes('<')) return text;
  return text.replaceAll('<OWNER_GITHUB>', owner).replaceAll('<OWNER>', owner);
}

function fillCommands(text, envText) {
  let next = text;
  for (const key of ['BUILD_CMD', 'TEST_CMD', 'LINT_CMD']) {
    const match = envText.match(new RegExp(`^${key}=(.*)$`, 'm'));
    if (match && match[1] && !match[1].includes('<')) next = next.replaceAll(`<${key}>`, () => match[1]);
    else if (match && !match[1]) next = next.replaceAll(`\`<${key}>\``, 'not configured in scripts/commands.env');
  }
  return next;
}

export function kitSha() {
  // Only trust git when the kit folder is itself the repository root. An npm
  // install sits in node_modules or the npx cache, which may be inside the
  // user's own repository, and that repository's HEAD is not a kit commit.
  const top = spawnSync('git', ['-C', packageRoot, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0) return '';
  try {
    if (fs.realpathSync(top.stdout.trim()) !== fs.realpathSync(packageRoot)) return '';
  } catch {
    return '';
  }
  const result = spawnSync('git', ['-C', packageRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : '';
}

export function kitVersion() {
  return JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
}

export function sdkWrapper(sha) {
  // A git checkout of the kit pins the exact commit from GitHub. A copy
  // installed from npm has no git history, so it pins the npm version instead.
  if (!sha) {
    return `#!/usr/bin/env bash
KIT_VERSION=${kitVersion()}
if [[ -z "$KIT_VERSION" ]]; then
  printf 'specs-driven-kit version is not recorded. Fix: sdk setup\\n' >&2
  exit 1
fi
if ! command -v npx >/dev/null 2>&1; then
  printf 'npx is not installed. Fix: install Node.js 18+.\\n' >&2
  exit 1
fi
root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
export npm_config_cache="$root/.npm-cache"
# Pass the kit's exit code through (0 ok, 1 check/validation failed, 2 usage, 130 aborted).
npx --yes "@orolab/specs-driven-kit@\${KIT_VERSION}" "$@"
code=$?
case "$code" in
  0 | 1 | 2 | 130) ;;
  *) printf 'Could not run @orolab/specs-driven-kit@%s (exit %s). Check network and npm registry access.\\n' "$KIT_VERSION" "$code" >&2 ;;
esac
exit "$code"
`;
  }
  return `#!/usr/bin/env bash
KIT_SHA=${sha}
if [[ -z "$KIT_SHA" ]]; then
  printf 'specs-driven-kit SHA is not recorded. Fix: sdk setup\\n' >&2
  exit 1
fi
if ! command -v npx >/dev/null 2>&1; then
  printf 'npx is not installed. Fix: install Node.js 18+.\\n' >&2
  exit 1
fi
root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
export npm_config_cache="$root/.npm-cache"
# Pass the kit's exit code through (0 ok, 1 check/validation failed, 2 usage, 130 aborted).
npx --yes "github:orolab-studio/specs-driven-kit#\${KIT_SHA}" "$@"
code=$?
case "$code" in
  0 | 1 | 2 | 130) ;;
  *) printf 'Could not run specs-driven-kit@%s (exit %s). Check GitHub read access.\\n' "$KIT_SHA" "$code" >&2 ;;
esac
exit "$code"
`;
}

export function linkCodexPrompts(dir, home = os.homedir()) {
  const source = path.join(dir, '.codex', 'prompts');
  if (!fs.existsSync(source)) return [];
  const dest = path.join(home, '.codex', 'prompts');
  fs.mkdirSync(dest, { recursive: true });
  const linked = [];
  for (const name of fs.readdirSync(source)) {
    const from = path.join(source, name);
    const to = path.join(dest, name);
    if (fs.existsSync(to)) continue;
    fs.symlinkSync(from, to);
    linked.push(name);
  }
  return linked;
}

function appendGitignore(existingText, incomingText) {
  if (!existingText) return { content: newline(incomingText) };
  const lines = existingText.split(/\r?\n/).map((line) => line.trim());
  const wanted = incomingText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const missing = wanted.filter((line) => {
    if (lines.includes(line)) return false;
    if (line === '.worktrees/' && lines.includes('.worktrees')) return false;
    return true;
  });
  if (missing.length === 0) {
    return { content: existingText.endsWith('\n') ? existingText : `${existingText}\n`, unchanged: true };
  }
  const base = existingText.endsWith('\n') ? existingText : `${existingText}\n`;
  return { content: `${base}${missing.join('\n')}\n` };
}

function appendManaged(existingText, incomingText) {
  if (!existingText) return { content: newline(incomingText) };
  if (existingText.includes(MARKER)) {
    return { content: existingText.endsWith('\n') ? existingText : `${existingText}\n`, unchanged: true };
  }
  const base = existingText.endsWith('\n') ? existingText : `${existingText}\n`;
  const incoming = incomingText.endsWith('\n') ? incomingText : `${incomingText}\n`;
  return { content: `${base}\n${incoming}` };
}

function replaceManaged(existingText, incomingText) {
  const start = incomingText.indexOf(MARKER);
  const block = start === -1 ? incomingText : incomingText.slice(start);
  const normalized = block.endsWith('\n') ? block : `${block}\n`;
  const at = existingText.indexOf(MARKER);
  const pre = existingText.slice(0, at);
  const after = existingText.slice(at);
  const known = new Set(normalized.split('\n').map((line) => line.trim()).filter(Boolean));
  const lines = after.split('\n');
  let index = 0;
  for (; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed || known.has(trimmed)) continue;
    break;
  }
  return `${pre}${normalized}${lines.slice(index).join('\n')}`;
}

function mergeKiroHooks(existingText, incomingText) {
  const incoming = JSON.parse(incomingText);
  if (!existingText) return { content: `${JSON.stringify(incoming, null, 2)}\n` };
  let existing;
  try {
    existing = JSON.parse(existingText);
  } catch {
    return { skip: true, note: 'guard.json is not JSON; left unchanged' };
  }
  if (!Array.isArray(existing.hooks)) {
    return { skip: true, note: 'guard.json is not schema v1; left unchanged' };
  }
  const names = new Set(existing.hooks.map((hook) => hook.name));
  for (const hook of incoming.hooks || []) {
    if (!names.has(hook.name)) existing.hooks.push(hook);
  }
  if (!existing.version) existing.version = 'v1';
  return { content: `${JSON.stringify(existing, null, 2)}\n` };
}

function lefthookWired(text) {
  return (text.includes('scripts/pre-commit.sh') && /pre-push:[\s\S]*ci-gates\.sh\s+test/.test(text)) || text.includes(LEFTHOOK_SDK);
}

const LEFTHOOK_SDK = 'scripts/lefthook-sdk.yml';

// Your own lefthook.yml keeps every line; the kit hooks come in through `extends:`.
export function addLefthookExtends(text) {
  if (text.includes(LEFTHOOK_SDK)) return text;
  const lines = text.replace(/\s+$/, '').split('\n');
  const at = lines.findIndex((line) => /^extends:/.test(line));
  if (at === -1) return `${lines.join('\n')}\n\n# specs-driven-kit: secret scan and kit gates\nextends:\n  - ${LEFTHOOK_SDK}\n`;
  const inline = lines[at].match(/^extends:\s*(\S.*)$/);
  if (inline) {
    const value = inline[1].trim();
    const items = value.startsWith('[') ? value.slice(1, -1).split(',').map((item) => item.trim()).filter(Boolean) : [value];
    lines.splice(at, 1, 'extends:', ...items.map((item) => `  - ${item}`), `  - ${LEFTHOOK_SDK}`);
  } else {
    let end = at + 1;
    while (end < lines.length && /^\s+-/.test(lines[end])) end += 1;
    lines.splice(end, 0, `  - ${LEFTHOOK_SDK}`);
  }
  return `${lines.join('\n')}\n`;
}

function mergeConfigText(existingText, incomingText) {
  if (!existingText) return { content: newline(incomingText) };
  const existing = parseConfig(existingText);
  const incoming = parseConfig(incomingText);
  const reserved = new Set(['schema', 'tool', 'tools', 'components', 'platforms', 'owner', 'owners', 'areas', 'modules', 'levels', 'limits', 'migratedFrom']);
  for (const [key, value] of Object.entries(existing)) {
    if (reserved.has(key)) continue;
    if (typeof value === 'string' || typeof value === 'number') incoming[key] = value;
  }
  for (const [area, value] of Object.entries(existing.modules || {})) {
    if (!incoming.areas.includes(area) && existing.moduleGuesses?.[area] !== value) incoming.modules[area] = value;
  }
  if (Number.isInteger(existing.review?.maxAutoRuns)) incoming.review = { maxAutoRuns: existing.review.maxAutoRuns };
  if (existing.limits) incoming.limits = { ...existing.limits };
  if (existing.owner && !String(existing.owner).includes('<')) incoming.owner = existing.owner;
  const content = writeConfig(incoming);
  const same = newline(existingText) === newline(content);
  return { content: newline(content), unchanged: same };
}

// The repo's default branch: origin/HEAD, else the current branch when it is a usual trunk name, else main.
export function defaultBranch(dir) {
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  const remote = git('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD');
  if (remote.status === 0 && remote.stdout.trim().startsWith('origin/')) return remote.stdout.trim().slice('origin/'.length);
  const current = git('symbolic-ref', '--quiet', '--short', 'HEAD');
  const name = current.status === 0 ? current.stdout.trim() : '';
  return ['main', 'master', 'trunk', 'develop'].includes(name) ? name : 'main';
}

export const GITLEAKS_ACTION = path.join('.github', 'actions', 'gitleaks', 'action.yml');

function ciWorkflowRel(dir) {
  const primary = path.join('.github', 'workflows', 'ci.yml');
  const alt = path.join('.github', 'workflows', 'specs-driven-ci.yml');
  const full = path.join(dir, primary);
  if (!fs.existsSync(full)) return primary;
  const text = fs.readFileSync(full, 'utf8');
  if (text.includes('scripts/ci-gates.sh') || text.includes('specs-driven-kit')) return primary;
  return alt;
}

// Files that stand in for each overlap id in the plan.
const OVERLAP_RELS = {
  ci: ['.github/workflows/ci.yml', '.github/workflows/specs-driven-ci.yml'],
  hooks: ['.githooks/pre-commit', '.githooks/pre-push', 'lefthook.yml', 'scripts/lefthook-sdk.yml'],
  'agent-review': ['.github/workflows/agent-review.yml'],
  devcontainer: ['.devcontainer/devcontainer.json'],
  codeowners: ['.github/CODEOWNERS'],
};

// The user's recorded decisions (specs-driven/manifest.json) change the plan:
// keep-theirs drops the kit file, replace overwrites it after a backup.
// An overlap nobody decided yet counts as keep-theirs: setup never touches the user's
// file or adds a rival one; /sdk:init settles it later.
function applyDecisions(dir, plan, prRel, components, levels) {
  const decisions = { ...readCanonical(dir) };
  for (const entry of pendingOverlaps(dir, components, levels)) decisions[entry.id] = { choice: 'keep-theirs', path: entry.existing[0] };
  let next = plan;
  for (const [id, entry] of Object.entries(decisions)) {
    const rels = id === 'pr-template' ? [prRel.split(path.sep).join('/'), '.github/PULL_REQUEST_TEMPLATE.md'] : OVERLAP_RELS[id];
    if (!rels) continue;
    if (entry.choice === 'keep-theirs') {
      next = next.filter((item) => !rels.includes(item.rel));
    } else if (entry.choice === 'replace') {
      for (const item of next) {
        if (!rels.includes(item.rel)) continue;
        item.refresh = true;
        item.backup = true;
        if (id === 'ci') {
          item.rel = '.github/workflows/ci.yml';
          item.dest = path.join(dir, item.rel);
        }
        if (id === 'pr-template') {
          item.rel = '.github/PULL_REQUEST_TEMPLATE.md';
          item.dest = path.join(dir, item.rel);
        }
      }
    }
  }
  return next;
}

export function planInit(dir, options) {
  const existing = readConfig(dir);
  const removed = options.removed || readRemoved(dir);
  const requested = options.tools || [options.tool];
  const previous = existing?.tools?.length ? existing.tools : existing?.tool ? [existing.tool] : [];
  const tools = !previous.length || options.force || options.exactTools ? requested : [...new Set([...previous, ...requested])];
  const primary = tools[0];
  const detected = detectStack(dir);
  const incomingAreas = options.areas?.length ? options.areas : detected.areas.length ? detected.areas : Object.keys(AREAS);
  const areas = options.exactAreas ? incomingAreas : [...new Set([...(existing?.areas || []), ...incomingAreas])];
  const detectedModules = detectModules(dir, detected);
  const modules = {};
  const moduleGuesses = {};
  for (const area of areas) {
    const given = options.modules?.[area];
    const current = existing?.modules?.[area];
    if (given && !validModulePath(dir, given)) throw new Error(`Module path does not exist in the checkout: ${given}`);
    if (given) modules[area] = given;
    else if (current && existing?.moduleGuesses?.[area] !== current) modules[area] = current;
    else {
      const guess = detectedModules[area] || (current && validModulePath(dir, current) ? current : '');
      if (guess) modules[area] = moduleGuesses[area] = guess;
    }
  }
  const owner = options.owner || existing?.owner || '<OWNER>';
  const sha = kitSha();
  const platforms = options.platforms || existing?.platforms || [];
  // Optional modules: kept from the last run unless the caller passes a new list.
  const components = (options.components || existing?.components || []).filter((id) => OPTIONAL_IDS.includes(id));
  // Adoption levels: the caller's, else the saved ones (all eight for an install that predates levels).
  const levels = options.levels || levelsOf(existing) || ALL_LEVELS;
  const config = { tool: primary, tools, levels, components, owner, ...(platforms.length ? { platforms } : {}), areas, modules, moduleGuesses, ...(sha ? { kit: sha } : {}) };
  const plan = [];
  const skills = skillsFor(options.exactAreas ? areas : options.areas?.length ? options.areas : detected.areas, levels);
  const commandsEnv = renderCommandsEnv(dir, detected);
  const skillsDir = skillRoot(primary);
  const instruction = fillCommands(
    readTemplate('instruction.md')
      .replace('{{MODULE_LAYOUT}}', Object.entries(modules).map(([area, rel]) => `- \`${rel}\`: ${area} module`).join('\n') ||
        '- Module paths are not configured yet; see `specs-driven/config.yaml`.')
      .replaceAll('{{SKILLS}}', skills.join(', '))
      .replaceAll('{{SKILLS_DIR}}', skillsDir),
    commandsEnv,
  );
  pushFile(plan, dir, 'AGENTS.md', wrapInstruction('codex', instruction), { merge: 'instruction' });
  if (tools.includes('claude')) {
    pushFile(plan, dir, 'CLAUDE.md', claudePointer(), { merge: 'instruction' });
  }
  if (tools.includes('kiro')) {
    pushFile(plan, dir, path.join('.kiro', 'steering', 'product.md'), kiroPointer(), { merge: 'instruction' });
  }
  for (const tool of tools) {
    for (const area of areas) {
      if (tool === 'codex' && (!modules[area] || modules[area] === '.' || !validModulePath(dir, modules[area]))) continue;
      pushFile(
        plan,
        dir,
        ruleRel(tool, area, { ...DEFAULT_MODULES, ...modules }),
        wrapRule(tool, area, modules[area] || DEFAULT_MODULES[area], readTemplate(path.join('rules', AREAS[area].template))),
      );
    }
  }
  const platformsForImage = platforms.length ? platforms : platformsFromAreas(areas);
  const sandbox = detectDevcontainer(dir, { platforms: platformsForImage, tools });
  const skillFiles = [];
  for (const skill of skills) {
    const content = readTemplate(path.join('skills', skill, 'SKILL.md'));
    skillFiles.push({ name: skill, content: newline(content) });
    pushFile(plan, dir, skillPath(primary, skill), content, { skill });
  }
  for (const tool of tools.slice(1)) {
    if (skillRoot(tool) === skillRoot(primary)) continue;
    plan.push({ rel: skillRoot(tool), dest: path.join(dir, skillRoot(tool)), linkTo: skillRoot(primary), skillFiles });
  }
  pushFile(plan, dir, path.join('specs-driven', 'config.yaml'), writeConfig(config), { merge: 'config' });
  pushFile(
    plan,
    dir,
    path.join('specs-driven', 'PLAYBOOK.md'),
    withOwner(readTemplate('PLAYBOOK.md'), owner).replaceAll('{{SKILLS_DIR}}', skillsDir).replaceAll('<CI_IMAGE>', sandbox.image || '<CI_IMAGE>'),
  );
  pushFile(plan, dir, path.join('specs-driven', 'specs', '.gitkeep'), '\n');
  pushFile(plan, dir, path.join('specs-driven', 'changes', 'archive', '.gitkeep'), '\n');
  pushFile(plan, dir, 'GOVERNANCE.md', withOwner(fs.readFileSync(path.join(packageRoot, 'GOVERNANCE.md'), 'utf8'), owner));
  pushFile(plan, dir, 'REVIEW.md', readTemplate('REVIEW.md'), { keep: true });
  for (const file of moduleFiles(activeModules(components, levels, removed), { dir, tools, platforms: platformsForImage, areas, sandbox, components })) {
    pushFile(plan, dir, file.rel, file.content, { executable: Boolean(file.executable) });
  }
  for (const tool of tools) {
    for (const name of COMMANDS) {
      let body = readTemplate(path.join('commands', `${name}.md`))
        .replaceAll('{{SLASH}}', slashFor(tool, name))
        .replaceAll('{{SKILLS_DIR}}', skillsDir);
      if (tool === 'codex') {
        body += '\nCodex reads prompts from ~/.codex/prompts, not from the repo. setup links these files there when you answer yes.\n';
      }
      pushFile(plan, dir, commandRel(tool, name), body);
    }
  }
  if (tools.includes('kiro')) {
    pushFile(
      plan,
      dir,
      path.join('.kiro', 'steering', 'sdk.md'),
      `---\ninclusion: manual\n---\n${MARKER}\nSlash commands are in .kiro/prompts. Type /sdk.\n`,
    );
  }
  const prDefault = path.join('.github', 'PULL_REQUEST_TEMPLATE.md');
  const prExisting = fs.existsSync(path.join(dir, prDefault)) ? fs.readFileSync(path.join(dir, prDefault), 'utf8') : '';
  const prRel = prExisting && !prExisting.includes(MARKER)
    ? path.join('.github', 'PULL_REQUEST_TEMPLATE', 'specs-driven.md')
    : prDefault;
  pushFile(plan, dir, prRel, readTemplate('github/pull_request_template.md'));
  for (const script of ['guard.sh', 'ci-gates.sh', 'pre-commit.sh', 'notify.sh', 'review-cap.sh', 'worktree-new.sh', 'worktree-prune.sh']) {
    pushFile(plan, dir, path.join('scripts', script), readTemplate(path.join('scripts', script)));
  }
  pushFile(plan, dir, path.join('scripts', 'sdk'), sdkWrapper(sha), { executable: true });
  pushFile(plan, dir, path.join('.githooks', 'pre-commit'), readTemplate(path.join('githooks', 'pre-commit')), {
    executable: true,
  });
  pushFile(plan, dir, path.join('.githooks', 'pre-push'), readTemplate(path.join('githooks', 'pre-push')), {
    executable: true,
  });
  pushFile(plan, dir, '.gitleaks.toml', readTemplate('gitleaks.toml'));
  pushFile(plan, dir, 'lefthook.yml', readTemplate('lefthook.yml'));
  const ownLefthook = fs.existsSync(path.join(dir, 'lefthook.yml')) && !fs.readFileSync(path.join(dir, 'lefthook.yml'), 'utf8').includes('bash scripts/pre-commit.sh');
  if (ownLefthook || fs.existsSync(path.join(dir, LEFTHOOK_SDK))) pushFile(plan, dir, LEFTHOOK_SDK, readTemplate('lefthook-sdk.yml'));
  pushFile(plan, dir, path.join('scripts', 'commands.env'), commandsEnv);
  pushFile(plan, dir, ciWorkflowRel(dir), readTemplate(path.join('github', 'workflows', 'ci.yml')).replace('branches: [main]', `branches: [${defaultBranch(dir)}]`));
  // Installed even when your own CI stays canonical: add `uses: ./.github/actions/gitleaks` to it.
  pushFile(plan, dir, GITLEAKS_ACTION, readTemplate(path.join('github', 'actions', 'gitleaks', 'action.yml')));
  const reviewName = primary === 'claude' ? 'agent-review.yml' : `agent-review-${primary}.yml`;
  const review = readTemplate(path.join('github', 'workflows', reviewName)).replaceAll('{{REVIEW_SKILL}}', skillPath(primary, 'reviewer'));
  pushFile(plan, dir, path.join('.github', 'workflows', 'agent-review.yml'), review);
  const agentRun = agentStep(primary);
  const idToken = primary === 'claude' || primary === 'codex' ? '  id-token: write' : '  # This tool has no OIDC login.';
  const workflow = readTemplate(path.join('github', 'workflows', 'agent-ready.yml'))
    .replaceAll('{{SKILLS_DIR}}', skillsDir)
    .replace('{{ID_TOKEN}}', idToken)
    .replace(/[ \t]*# \{\{AGENT_RUN\}\}/, agentRun.trimEnd());
  pushFile(plan, dir, path.join('.github', 'workflows', 'agent-ready.yml'), workflow);
  pushFile(plan, dir, path.join('specs-driven', 'feature-map.md'), renderFeatureMap(dir));
  pushFile(plan, dir, path.join('specs-driven', 'agent-prompt.md'), readTemplate('agent-prompt.md').replaceAll('{{SKILLS_DIR}}', skillsDir));
  pushFile(plan, dir, path.join('specs-driven', 'ruleset.json'), readTemplate('ruleset.json'));
  pushFile(plan, dir, path.join('.github', 'CODEOWNERS'), withOwner(codeownersFor(readTemplate('github/CODEOWNERS'), dir, tools, levels, detected), owner));
  if (tools.includes('claude')) {
    pushFile(plan, dir, path.join('.claude', 'agents', 'reviewer.md'), readTemplate(path.join('agents', 'reviewer.md')));
    pushFile(plan, dir, path.join('.claude', 'settings.json'), claudeSettingsFor(readTemplate(path.join('hooks', 'claude-settings.json')), detected), {
      merge: 'claude-settings',
    });
  }
  if (tools.includes('kiro')) {
    pushFile(plan, dir, path.join('.kiro', 'hooks', 'guard.json'), readTemplate(path.join('hooks', 'kiro-guard.json')), {
      merge: 'kiro-hooks',
    });
  }
  if (tools.includes('codex')) {
    pushFile(plan, dir, path.join('.codex', 'hooks.json'), readTemplate(path.join('hooks', 'codex-hooks.json')), {
      merge: 'json-hooks',
    });
  }
  if (tools.includes('cursor')) {
    pushFile(plan, dir, path.join('.cursor', 'hooks.json'), readTemplate(path.join('hooks', 'cursor-hooks.json')), {
      merge: 'json-hooks',
    });
  }
  pushFile(plan, dir, '.gitignore', gitignoreLines(tools).join('\n'), { merge: 'gitignore' });
  // Kit scripts must keep LF endings, or bash fails on a Windows checkout with core.autocrlf.
  pushFile(plan, dir, '.gitattributes', readTemplate('gitattributes').trim(), { merge: 'gitignore' });
  // Files of levels that are off are left out (and pruned when unedited).
  const leveled = plan.filter((item) => item.linkTo || fileActive(item.rel, levels));
  const selected = applyDecisions(dir, leveled, prRel, components, levels).filter((item) => !removed.includes(item.rel));
  // On secondary tools a skill is a relative symlink or a fallback copy; do not
  // recreate either when its canonical file (or local copy) has been removed.
  for (const item of selected) {
    if (!item.linkTo) continue;
    item.skillFiles = item.skillFiles.filter(({ name }) =>
      !removed.includes(`${item.linkTo}/${name}/SKILL.md`) && !removed.includes(`${item.rel}/${name}/SKILL.md`));
  }
  return { plan: selected, config, hint: tools.map((tool) => invocationHint(tool)).join(' ') };
}

function keptSkill(name) {
  return `user skill kept: ${name}; the kit flow will use this version`;
}

function lstat(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

function generatedCopy(content, source) {
  const header = `<!-- generated, edit source: ${source} -->\n`;
  const match = content.match(/^---\n[\s\S]*?\n---\n/);
  return match ? `${match[0]}${header}${content.slice(match[0].length)}` : `${header}${content}`;
}

// Link each kit skill from an extra tool's folder to the primary tool's folder.
function linkSkills(item, results, { dryRun }) {
  const root = lstat(item.dest);
  if (root && !root.isDirectory()) {
    results.push({ path: item.rel, action: 'skip', note: 'skills path left unchanged' });
    return;
  }
  const projectRoot = item.dest.slice(0, item.dest.length - item.rel.length);
  for (const skill of item.skillFiles || []) {
    const rel = `${item.rel}/${skill.name}`;
    const dest = path.join(item.dest, skill.name);
    const target = path.relative(item.dest, path.join(projectRoot, item.linkTo, skill.name));
    const current = lstat(dest);
    if (current?.isSymbolicLink() && fs.readlinkSync(dest) === target) {
      results.push({ path: rel, action: 'skip' });
      continue;
    }
    if (current) {
      results.push({ path: rel, action: 'skip', note: keptSkill(skill.name) });
      continue;
    }
    if (dryRun) {
      results.push({ path: rel, action: 'would-link' });
      continue;
    }
    fs.mkdirSync(item.dest, { recursive: true });
    try {
      fs.symlinkSync(target, dest);
      results.push({ path: rel, action: 'link' });
    } catch {
      fs.mkdirSync(dest, { recursive: true });
      fs.writeFileSync(path.join(dest, 'SKILL.md'), generatedCopy(skill.content, `${item.linkTo}/${skill.name}/SKILL.md`));
      results.push({ path: `${rel}/SKILL.md`, action: 'create' });
    }
  }
}

// Older kits kept skills in a root skills/ folder and linked tool folders to it.
// Move kit skills into the primary tool's folder. Never touch user skills.
export function migrateRootSkills(dir, primary, { dryRun = false } = {}) {
  const results = [];
  const rootSkills = path.join(dir, 'skills');
  for (const tool of TOOLS) {
    const link = path.join(dir, skillRoot(tool));
    const stat = lstat(link);
    if (stat?.isSymbolicLink() && path.resolve(path.dirname(link), fs.readlinkSync(link)) === rootSkills) {
      if (!dryRun) fs.unlinkSync(link);
      results.push({ path: skillRoot(tool), action: dryRun ? 'would-unlink' : 'unlink', note: 'old link to skills/' });
    }
  }
  const rootStat = lstat(rootSkills);
  if (!rootStat?.isDirectory()) return results;
  const canonical = skillRoot(primary);
  const userSkills = [];
  for (const name of fs.readdirSync(rootSkills).sort()) {
    const file = path.join(rootSkills, name, 'SKILL.md');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (!text.includes(MARKER)) {
      userSkills.push(name);
      continue;
    }
    const destDir = path.join(dir, canonical, name);
    const destStat = lstat(destDir);
    const oldLink = destStat?.isSymbolicLink() && path.resolve(path.dirname(destDir), fs.readlinkSync(destDir)) === path.join(rootSkills, name);
    if (oldLink && !dryRun) fs.unlinkSync(destDir);
    if (destStat && !oldLink) {
      results.push({ path: `skills/${name}`, action: 'skip', note: `${canonical}/${name} already exists; root copy left in place` });
      continue;
    }
    if (!dryRun) {
      fs.mkdirSync(path.dirname(destDir), { recursive: true });
      fs.renameSync(path.join(rootSkills, name), destDir);
    }
    results.push({ path: `${canonical}/${name}`, action: dryRun ? 'would-move' : 'move', note: `from skills/${name}` });
  }
  for (const tool of TOOLS) {
    if (tool === primary) continue;
    const toolRoot = path.join(dir, skillRoot(tool));
    if (!lstat(toolRoot)?.isDirectory()) continue;
    for (const name of fs.readdirSync(toolRoot)) {
      const entry = path.join(toolRoot, name);
      if (!lstat(entry)?.isSymbolicLink()) continue;
      if (path.resolve(toolRoot, fs.readlinkSync(entry)) !== path.join(rootSkills, name)) continue;
      if (fs.existsSync(entry)) continue;
      if (!dryRun) fs.unlinkSync(entry);
    }
  }
  if (!dryRun && fs.readdirSync(rootSkills).length === 0) {
    fs.rmdirSync(rootSkills);
    results.push({ path: 'skills', action: 'remove', note: 'empty after move' });
  }
  for (const name of userSkills) {
    results.push({ path: `skills/${name}`, action: 'skip', note: `not a kit skill; left in place. Move it to ${canonical}/${name} if a tool should load it` });
  }
  return results;
}

function agentStep(tool) {
  const text = readTemplate('agent-runs.txt');
  const marker = `# tool:${tool}\n`;
  const start = text.indexOf(marker);
  if (start === -1) throw new Error(`Missing agent run for ${tool}`);
  const rest = text.slice(start + marker.length);
  const next = rest.indexOf('\n# tool:');
  return (next === -1 ? rest : rest.slice(0, next)).replace(/\s+$/, '');
}

export async function applyPlan(plan, { force = false, dryRun = false, yes = false, confirm }) {
  const existing = plan.filter((item) => fs.existsSync(item.dest) && !item.always);
  let overwrite = Boolean(force);
  if (existing.length && !force && !dryRun && !yes && confirm) overwrite = Boolean(await confirm(existing));
  const results = [];
  for (const item of plan) {
    if (item.linkTo) {
      linkSkills(item, results, { dryRun });
      continue;
    }
    const exists = fs.existsSync(item.dest);
    const writeOver = overwrite || item.always || item.refresh;
    if (item.refresh && !item.merge && !item.keep && exists) {
      const current = fs.readFileSync(item.dest, 'utf8');
      if (current === item.content) {
        results.push({ path: item.rel, action: 'unchanged' });
        continue;
      }
      if (dryRun) {
        results.push({ path: item.rel, action: 'would-update', note: item.backup ? 'replaces yours; backup kept' : 'kit file updated in place' });
        continue;
      }
      if (item.backup) {
        try { fs.writeFileSync(`${item.dest}.sdk-backup`, current, { flag: 'wx', mode: 0o600 }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      fs.writeFileSync(item.dest, item.content);
      if (item.dest.endsWith('.sh') || item.executable) fs.chmodSync(item.dest, 0o755);
      results.push({ path: item.rel, action: 'update', note: item.backup ? `replaced yours; backup at ${item.rel}.sdk-backup` : 'outdated kit file updated in place' });
      continue;
    }
    if (item.keep && exists) {
      results.push({ path: item.rel, action: 'skip' });
      continue;
    }
    if (exists && item.skill) {
      const current = fs.readFileSync(item.dest, 'utf8');
      if (current !== item.content) {
        results.push({ path: item.rel, action: 'skip', note: keptSkill(item.skill) });
      } else {
        results.push({ path: item.rel, action: 'unchanged' });
      }
      continue;
    }
    if (item.merge === 'instruction') {
      if (!exists) {
        if (dryRun) {
          results.push({ path: item.rel, action: 'would-create' });
          continue;
        }
        fs.mkdirSync(path.dirname(item.dest), { recursive: true });
        fs.writeFileSync(item.dest, item.content);
        results.push({ path: item.rel, action: 'create' });
        continue;
      }
      const current = fs.readFileSync(item.dest, 'utf8');
      if (!writeOver || !current.includes(MARKER)) {
        const merged = appendManaged(current, item.content);
        if (merged.unchanged) {
          results.push({ path: item.rel, action: 'skip' });
          continue;
        }
        if (dryRun) {
          results.push({ path: item.rel, action: 'would-append' });
          continue;
        }
        fs.mkdirSync(path.dirname(item.dest), { recursive: true });
        fs.writeFileSync(item.dest, merged.content);
        results.push({ path: item.rel, action: 'append' });
        continue;
      }
      const merged = replaceManaged(current, item.content);
      if (dryRun) {
        results.push({ path: item.rel, action: merged === current ? 'would-skip' : 'would-update' });
        continue;
      }
      if (merged !== current) fs.writeFileSync(item.dest, merged);
      results.push({ path: item.rel, action: merged === current ? 'unchanged' : 'update' });
      continue;
    }
    if (item.merge === 'gitignore') {
      const mergeFn = item.merge === 'gitignore' ? appendGitignore : appendManaged;
      if (dryRun) {
        results.push({ path: item.rel, action: exists ? 'would-append' : 'would-create' });
        continue;
      }
      const current = exists ? fs.readFileSync(item.dest, 'utf8') : '';
      const merged = mergeFn(current, item.content);
      if (merged.unchanged) {
        results.push({ path: item.rel, action: 'skip' });
        continue;
      }
      fs.mkdirSync(path.dirname(item.dest), { recursive: true });
      fs.writeFileSync(item.dest, merged.content);
      results.push({ path: item.rel, action: exists ? 'append' : 'create' });
      continue;
    }
    if (item.merge === 'config') {
      if (dryRun) {
        results.push({ path: item.rel, action: exists ? 'merge' : 'create' });
        continue;
      }
      if (writeOver && exists) {
        fs.mkdirSync(path.dirname(item.dest), { recursive: true });
        fs.writeFileSync(item.dest, item.content);
        results.push({ path: item.rel, action: 'overwrite' });
        continue;
      }
      const current = exists ? fs.readFileSync(item.dest, 'utf8') : '';
      const merged = mergeConfigText(current, item.content);
      if (merged.unchanged) {
        results.push({ path: item.rel, action: 'skip' });
        continue;
      }
      fs.mkdirSync(path.dirname(item.dest), { recursive: true });
      fs.writeFileSync(item.dest, merged.content);
      results.push({ path: item.rel, action: exists ? 'merge' : 'create' });
      continue;
    }
    if (item.merge) {
      const current = exists ? fs.readFileSync(item.dest, 'utf8') : '';
      const merged = item.merge === 'kiro-hooks' ? mergeKiroHooks(current, item.content) : mergeClaudeSettings(current, item.content, item.merge === 'claude-settings' && item.refresh);
      if (merged.skip) {
        results.push({ path: item.rel, action: 'skip', note: merged.note || '' });
        continue;
      }
      if (dryRun) {
        results.push({ path: item.rel, action: exists ? 'merge' : 'create' });
        continue;
      }
      fs.mkdirSync(path.dirname(item.dest), { recursive: true });
      fs.writeFileSync(item.dest, merged.content);
      results.push({ path: item.rel, action: exists ? 'merge' : 'create' });
      continue;
    }
    if (item.rel === 'lefthook.yml' && exists && !writeOver) {
      const current = fs.readFileSync(item.dest, 'utf8');
      if (!lefthookWired(current)) {
        if (!dryRun) fs.writeFileSync(item.dest, addLefthookExtends(current));
        results.push({
          path: item.rel,
          action: dryRun ? 'would-merge' : 'merge',
          note: `kept your hooks; added extends: ${LEFTHOOK_SDK} for the secret scan and kit gates`,
        });
        continue;
      }
    }
    if (dryRun) {
      results.push({ path: item.rel, action: exists ? (writeOver ? 'would-overwrite' : 'would-skip') : 'would-create' });
      continue;
    }
    if (exists && !writeOver) {
      results.push({ path: item.rel, action: 'skip' });
      continue;
    }
    fs.mkdirSync(path.dirname(item.dest), { recursive: true });
    fs.writeFileSync(item.dest, item.content);
    if (item.dest.endsWith('.sh') || item.executable) fs.chmodSync(item.dest, 0o755);
    results.push({ path: item.rel, action: exists ? 'overwrite' : 'create' });
  }
  return results;
}

export function installGitHooks(dir, { dryRun = false } = {}) {
  const inside = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8' });
  if (inside.status !== 0) return 'Not a git repo: skipped git hook install.';
  const binary = spawnSync('lefthook', ['version'], { cwd: dir, encoding: 'utf8' });
  const npx = binary.status === 0
    ? null
    : spawnSync('npx', ['--no-install', 'lefthook', 'version'], { cwd: dir, encoding: 'utf8' });
  const runner = binary.status === 0 ? ['lefthook'] : npx?.status === 0 ? ['npx', '--no-install', 'lefthook'] : null;
  if (runner) {
    if (dryRun) return 'Would run lefthook install.';
    const installed = spawnSync(runner[0], [...runner.slice(1), 'install'], { cwd: dir, encoding: 'utf8' });
    if (installed.status === 0) return 'Installed git hooks with lefthook install.';
  }
  if (dryRun) return 'Would set core.hooksPath=.githooks (lefthook is not available).';
  const current = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8' });
  const existing = (current.stdout || '').trim();
  if (existing && existing !== '.githooks') {
    return `core.hooksPath is already ${existing}. Left unchanged. Sample remains at .githooks/pre-commit.`;
  }
  const set = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: dir, encoding: 'utf8' });
  if (set.status !== 0) return 'Could not set core.hooksPath.';
  return 'Installed git hooks: core.hooksPath=.githooks (lefthook is not available).';
}
