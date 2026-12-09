import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig, readConfig, writeConfig } from './config.js';
import { AREA_SKILLS, AREAS, COMMANDS, CORE_SKILLS, MARKER, packageRoot } from './constants.js';
import { renderFeatureMap } from './feature-map.js';
import { claudePointer, invocationHint, kiroPointer, mcpRel, ruleRel, skillRoot, wrapInstruction, wrapRule } from './layout.js';
import { detectModules, detectStack, renderCommandsEnv } from './stack.js';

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
    if (!/^[A-Za-z0-9._/-]+$/.test(rawPath) || rawPath.startsWith('/')) {
      throw new Error(`Unsafe module path: ${rawPath}`);
    }
    modules[key] = rawPath;
  }
  return modules;
}

export function skillsFor(areas) {
  return [...new Set([...CORE_SKILLS, ...(areas || []).flatMap((area) => AREA_SKILLS[area] || [])])];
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
  });
}

function mergeClaudeSettings(existingText, incomingText) {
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
      const present = current.some((item) => (item.hooks || []).some((hook) => commands.includes(hook.command)));
      if (!present) current.push(group);
    }
    existing.hooks[event] = current;
  }
  if (incoming.version && !existing.version) existing.version = incoming.version;
  if (Array.isArray(incoming.permissions?.deny)) {
    if (!existing.permissions || typeof existing.permissions !== 'object' || Array.isArray(existing.permissions)) {
      existing.permissions = {};
    }
    const deny = new Set([...(existing.permissions.deny || []), ...incoming.permissions.deny]);
    existing.permissions.deny = [...deny];
  }
  return { content: `${JSON.stringify(existing, null, 2)}\n` };
}

const GITIGNORE_LINES = ['.worktrees/', '.worktree.env', '.env', '.env.*', '!.env.example', '.local/', '.sdk/'];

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
    if (match && match[1] && !match[1].includes('<')) next = next.replaceAll(`<${key}>`, match[1]);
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

function sdkWrapper(sha) {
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
if ! npx --yes "@orolab/specs-driven-kit@\${KIT_VERSION}" "$@"; then
  code=$?
  printf 'Could not run @orolab/specs-driven-kit@%s (exit %s). Check network and npm registry access.\\n' "$KIT_VERSION" "$code" >&2
  exit "$code"
fi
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
if ! npx --yes "github:orolab-studio/specs-driven-kit#\${KIT_SHA}" "$@"; then
  code=$?
  printf 'Could not run specs-driven-kit@%s (exit %s). Check GitHub read access.\\n' "$KIT_SHA" "$code" >&2
  exit "$code"
fi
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
  const wanted = GITIGNORE_LINES;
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

const LEFTHOOK_SNIPPET = `pre-commit:
  commands:
    gates:
      run: bash scripts/pre-commit.sh
pre-push:
  commands:
    test:
      run: bash scripts/ci-gates.sh test
`;

function lefthookWired(text) {
  return text.includes('scripts/pre-commit.sh') && /pre-push:[\s\S]*ci-gates\.sh\s+test/.test(text);
}

function mergeConfigText(existingText, incomingText) {
  if (!existingText) return { content: newline(incomingText) };
  const existing = parseConfig(existingText);
  const incoming = parseConfig(incomingText);
  const reserved = new Set(['schema', 'tool', 'tools', 'owner', 'owners', 'areas', 'modules', 'level']);
  for (const [key, value] of Object.entries(existing)) {
    if (reserved.has(key)) continue;
    if (typeof value === 'string' || typeof value === 'number') incoming[key] = value;
  }
  incoming.modules = { ...(existing.modules || {}), ...(incoming.modules || {}) };
  if (Number.isInteger(existing.review?.maxAutoRuns)) incoming.review = { maxAutoRuns: existing.review.maxAutoRuns };
  if (existing.owner && !String(existing.owner).includes('<')) incoming.owner = existing.owner;
  const content = writeConfig(incoming);
  const same = newline(existingText) === newline(content);
  return { content: newline(content), unchanged: same };
}

function ciWorkflowRel(dir) {
  const primary = path.join('.github', 'workflows', 'ci.yml');
  const alt = path.join('.github', 'workflows', 'specs-driven-ci.yml');
  const full = path.join(dir, primary);
  if (!fs.existsSync(full)) return primary;
  const text = fs.readFileSync(full, 'utf8');
  if (text.includes('scripts/ci-gates.sh') || text.includes('specs-driven-kit')) return primary;
  return alt;
}

function skillLinkTarget(tool) {
  return path.relative(path.dirname(skillRoot(tool)), 'skills');
}

export function planInit(dir, options) {
  const existing = readConfig(dir);
  const requested = options.tools || [options.tool];
  const previous = existing?.tools?.length ? existing.tools : existing?.tool ? [existing.tool] : [];
  const tools = !previous.length || options.force ? requested : [...new Set([...previous, ...requested])];
  const primary = tools[0];
  const detected = detectStack(dir);
  const incomingAreas = options.areasExplicit
    ? options.areas
    : detected.areas.length
      ? detected.areas
      : Object.keys(AREAS);
  const areas = [...new Set([...(existing?.areas || []), ...incomingAreas])];
  const modules = { ...detectModules(dir), ...(existing?.modules || {}), ...(options.modules || {}) };
  const owner = options.owner || existing?.owner || '<OWNER>';
  const sha = kitSha();
  const config = { tool: primary, tools, owner, areas, modules, ...(sha ? { kit: sha } : {}) };
  const plan = [];
  const recipeAreas = options.areasExplicit ? options.areas : detected.areas;
  const skills = skillsFor(recipeAreas);
  const commandsEnv = renderCommandsEnv(dir);
  const instruction = fillCommands(readTemplate('instruction.md').replaceAll('{{SKILLS}}', skills.join(', ')), commandsEnv);
  pushFile(plan, dir, 'AGENTS.md', wrapInstruction('codex', instruction), { merge: 'instruction' });
  if (tools.includes('claude')) {
    pushFile(plan, dir, 'CLAUDE.md', claudePointer(), { merge: 'instruction' });
  }
  if (tools.includes('kiro')) {
    pushFile(plan, dir, path.join('.kiro', 'steering', 'product.md'), kiroPointer(), { merge: 'instruction' });
  }
  for (const tool of tools) {
    for (const area of areas) {
      pushFile(
        plan,
        dir,
        ruleRel(tool, area, modules),
        wrapRule(tool, area, modules[area], readTemplate(path.join('rules', AREAS[area].template))),
      );
    }
  }
  const skillFiles = [];
  for (const skill of skills) {
    const content = readTemplate(path.join('skills', skill, 'SKILL.md'));
    skillFiles.push({ name: skill, content: newline(content) });
    pushFile(plan, dir, path.join('skills', skill, 'SKILL.md'), content);
  }
  for (const tool of tools) {
    plan.push({
      rel: skillRoot(tool).split(path.sep).join('/'),
      dest: path.join(dir, skillRoot(tool)),
      symlink: skillLinkTarget(tool),
      skillFiles,
    });
  }
  pushFile(plan, dir, path.join('specs-driven', 'config.yaml'), writeConfig(config), { merge: 'config' });
  pushFile(plan, dir, path.join('specs-driven', 'PLAYBOOK.md'), withOwner(readTemplate('PLAYBOOK.md'), owner));
  pushFile(plan, dir, path.join('specs-driven', 'specs', '.gitkeep'), '\n');
  pushFile(plan, dir, path.join('specs-driven', 'changes', 'archive', '.gitkeep'), '\n');
  pushFile(plan, dir, 'GOVERNANCE.md', withOwner(fs.readFileSync(path.join(packageRoot, 'GOVERNANCE.md'), 'utf8'), owner));
  pushFile(plan, dir, 'REVIEW.md', readTemplate('REVIEW.md'), { keep: true });
  pushFile(plan, dir, path.join('.devcontainer', 'devcontainer.json'), readTemplate('devcontainer/devcontainer.json'));
  pushFile(plan, dir, path.join('.devcontainer', 'init-firewall.sh'), readTemplate('devcontainer/init-firewall.sh'), {
    executable: true,
  });
  pushFile(plan, dir, path.join('.devcontainer', 'firewall-allow.txt'), readTemplate('devcontainer/firewall-allow.txt'));
  for (const tool of tools) {
    const mcp = mcpRel(tool);
    if (mcp) pushFile(plan, dir, mcp, readTemplate('mcp/mcp.json'));
    for (const name of COMMANDS) {
      let body = readTemplate(path.join('commands', `${name}.md`)).replaceAll('{{SLASH}}', slashFor(tool, name));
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
  pushFile(plan, dir, path.join('scripts', 'commands.env'), commandsEnv);
  pushFile(plan, dir, ciWorkflowRel(dir), readTemplate(path.join('github', 'workflows', 'ci.yml')));
  const reviewName = primary === 'claude' ? 'agent-review.yml' : `agent-review-${primary}.yml`;
  const review = readTemplate(path.join('github', 'workflows', reviewName)).replaceAll('{{REVIEW_SKILL}}', 'skills/reviewer/SKILL.md');
  pushFile(plan, dir, path.join('.github', 'workflows', 'agent-review.yml'), review);
  const agentRun = agentStep(primary);
  const idToken = primary === 'claude' || primary === 'codex' ? '  id-token: write' : '  # This tool has no OIDC login.';
  const workflow = readTemplate(path.join('github', 'workflows', 'agent-ready.yml'))
    .replace('{{ID_TOKEN}}', idToken)
    .replace(/[ \t]*# \{\{AGENT_RUN\}\}/, agentRun.trimEnd());
  pushFile(plan, dir, path.join('.github', 'workflows', 'agent-ready.yml'), workflow);
  pushFile(plan, dir, path.join('specs-driven', 'feature-map.md'), renderFeatureMap(dir));
  pushFile(plan, dir, path.join('specs-driven', 'agent-prompt.md'), readTemplate('agent-prompt.md'));
  pushFile(plan, dir, path.join('specs-driven', 'ruleset.json'), readTemplate('ruleset.json'));
  pushFile(plan, dir, path.join('.github', 'CODEOWNERS'), withOwner(readTemplate('github/CODEOWNERS'), owner));
  if (tools.includes('claude')) {
    pushFile(plan, dir, path.join('.claude', 'settings.json'), readTemplate(path.join('hooks', 'claude-settings.json')), {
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
  pushFile(plan, dir, '.gitignore', readTemplate('gitignore'), { merge: 'gitignore' });
  return { plan, config, hint: tools.map((tool) => invocationHint(tool)).join(' ') };
}

function keptSkill(name) {
  return `user skill kept: ${name}; the kit flow will use this version`;
}

function linkOneSkill(item, skill, results, { dryRun }) {
  const dest = path.join(item.dest, skill.name);
  const root = path.resolve(item.dest, '..', '..');
  const target = path.relative(item.dest, path.join(root, 'skills', skill.name));
  let current = null;
  try {
    current = fs.lstatSync(dest);
  } catch {
    current = null;
  }
  if (current?.isSymbolicLink() && fs.readlinkSync(dest) === target) {
    results.push({ path: `${item.rel}/${skill.name}`, action: 'skip' });
    return;
  }
  if (current) {
    results.push({ path: `${item.rel}/${skill.name}`, action: 'skip', note: keptSkill(skill.name) });
    return;
  }
  if (dryRun) {
    results.push({ path: `${item.rel}/${skill.name}`, action: 'would-link' });
    return;
  }
  try {
    fs.symlinkSync(target, dest);
    results.push({ path: `${item.rel}/${skill.name}`, action: 'link' });
  } catch {
    const file = path.join(dest, 'SKILL.md');
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(file, `<!-- generated, edit source: skills/${skill.name}/SKILL.md -->\n${skill.content}`);
    results.push({ path: `${item.rel}/${skill.name}/SKILL.md`, action: 'create' });
  }
}

function linkSkills(item, results, { dryRun }) {
  let current = null;
  try {
    current = fs.lstatSync(item.dest);
  } catch {
    current = null;
  }
  if (current?.isSymbolicLink() && fs.readlinkSync(item.dest) === item.symlink) {
    results.push({ path: item.rel, action: dryRun ? 'would-skip' : 'skip' });
    return;
  }
  if (current?.isDirectory()) {
    for (const skill of item.skillFiles || []) linkOneSkill(item, skill, results, { dryRun });
    return;
  }
  if (current) {
    results.push({ path: item.rel, action: 'skip', note: 'skills path left unchanged' });
    return;
  }
  if (dryRun) {
    results.push({ path: item.rel, action: 'would-link' });
    return;
  }
  fs.mkdirSync(path.dirname(item.dest), { recursive: true });
  try {
    fs.symlinkSync(item.symlink, item.dest);
    results.push({ path: item.rel, action: 'link' });
  } catch {
    for (const skill of item.skillFiles || []) {
      const dest = path.join(item.dest, skill.name, 'SKILL.md');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, `<!-- generated, edit source: skills/${skill.name}/SKILL.md -->\n${skill.content}`);
    }
    results.push({ path: item.rel, action: 'copy' });
  }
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
    if (item.symlink) {
      linkSkills(item, results, { dryRun });
      continue;
    }
    const exists = fs.existsSync(item.dest);
    const writeOver = overwrite || item.always;
    if (item.keep && exists) {
      results.push({ path: item.rel, action: 'skip' });
      continue;
    }
    if (exists && item.rel.startsWith('skills/') && item.rel.endsWith('/SKILL.md')) {
      const current = fs.readFileSync(item.dest, 'utf8');
      const name = item.rel.split('/')[1];
      if (current !== item.content) {
        results.push({ path: item.rel, action: 'skip', note: keptSkill(name) });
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
      const merged = item.merge === 'kiro-hooks' ? mergeKiroHooks(current, item.content) : mergeClaudeSettings(current, item.content);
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
        results.push({
          path: item.rel,
          action: 'skip',
          note: `lefthook.yml does not call the kit hooks. Merge this snippet:\n${LEFTHOOK_SNIPPET}`,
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
