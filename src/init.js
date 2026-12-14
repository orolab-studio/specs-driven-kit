import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { UsageError } from './args.js';
import { readConfig, selectedTools } from './config.js';
import { MARKER } from './constants.js';
import { closeLevels, levelsOf, parseLevels } from './levels.js';
import { planInit, applyPlan } from './scaffold.js';
import { manifestHash, readAccepted, readCanonical, readManifest, readRemoved, recordManifest } from './prune.js';
import { pendingOverlaps, writePending, detectOverlaps } from './overlaps.js';
import { isTestFile, listChangeIds } from './workspace.js';

function git(dir, ...args) {
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 5000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return result.status === 0 ? result.stdout : '';
}

export function checkedPath(dir, rel) {
  const parts = rel.split('/');
  if (parts.some((part) => !part || ['.', '..', '.git'].includes(part)) || rel.includes('\\')) {
    throw new UsageError(`Unsafe init path: ${rel}`);
  }
  let file = dir;
  for (const [i, part] of parts.entries()) {
    file = path.join(file, part);
    try {
      const stat = fs.lstatSync(file);
      if (i === parts.length - 1 ? (!stat.isFile() || stat.nlink > 1) : !stat.isDirectory()) {
        throw new UsageError(`Init will not touch linked or non-file path: ${rel}`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return file;
}

function read(dir, rel) {
  const file = checkedPath(dir, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function write(dir, rel, text) {
  const file = checkedPath(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o600 });
}

export const initPhase = (dir) => read(dir, '.sdk/phase').trim();

export function startInit(dir) {
  checkedPath(dir, 'specs-driven/config.yaml');
  if (!readConfig(dir)) throw new UsageError('Run sdk setup before starting init.');
  if (listChangeIds(dir).length) throw new UsageError('Init cannot start while a kit change is open.');
  const phase = initPhase(dir);
  if (phase && phase !== 'init') throw new UsageError(`Init cannot replace the ${phase} phase.`);
  if (!phase) write(dir, '.sdk/phase', 'init\n');
}

export function endInit(dir) {
  if (initPhase(dir) !== 'init') return;
  const approval = checkedPath(dir, APPROVAL);
  if (fs.existsSync(approval)) fs.unlinkSync(approval);
  fs.unlinkSync(checkedPath(dir, '.sdk/phase'));
}

function options(config, levels) {
  const tools = selectedTools(config);
  if (!tools.length) throw new UsageError('No kit tool selected. Run sdk setup first.');
  return { tool: tools[0], tools, exactTools: true, areas: config.areas, exactAreas: true,
    modules: config.modules, owner: config.owner, platforms: config.platforms, components: config.components, levels };
}

function currentConfig(dir) {
  checkedPath(dir, 'specs-driven/config.yaml');
  const config = readConfig(dir);
  if (!config) throw new UsageError('Run sdk setup before init.');
  return config;
}

function isOwn(obj, key) {
  return Object.hasOwn(obj, key);
}

function prunePreview(dir, config, current, next) {
  if (current.join() === next.join()) return [];
  const before = planInit(dir, options(config, current)).plan;
  const after = new Set(planInit(dir, options(config, next)).plan.map((entry) => entry.rel));
  const manifest = readManifest(dir);
  return before.filter((entry) => !entry.linkTo && !after.has(entry.rel) && isOwn(manifest, entry.rel))
    .flatMap(({ rel }) => {
      const file = checkedPath(dir, rel);
      if (!fs.existsSync(file)) return [];
      const hash = manifestHash(fs.readFileSync(file));
      return [{ path: rel, action: manifest[rel] === hash ? 'remove' : 'keep edited', hash }];
    });
}

function readiness(dir, config) {
  const files = git(dir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean);
  const tests = files.filter((file) => !file.startsWith('specs-driven/') && !file.startsWith('.claude/worktrees/') && !file.startsWith('.worktrees/') && isTestFile(file));
  const pkgPaths = new Set(files.filter((file) => file.endsWith('/package.json') || file === 'package.json').map((file) => path.posix.dirname(file)));
  const tested = new Set();
  for (const test of tests) {
    let folder = path.posix.dirname(test);
    for (;;) {
      if (pkgPaths.has(folder)) { tested.add(folder); break; }
      if (folder === '.') break;
      folder = path.posix.dirname(folder);
    }
  }
  const reasons = [];
  const web = config.modules?.web;
  if (web && !tests.some((file) => web === '.' || file.startsWith(`${web}/`))) reasons.push('no tests in the web module');
  if (pkgPaths.size > 1 && tested.size < 2) reasons.push('fewer than two packages with tests');
  if (!/^MUTATION_CMD=(?!\s*$|<)[^\r\n]+$/m.test(read(dir, 'scripts/commands.env'))) reasons.push('no MUTATION_CMD');
  const worktrees = git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('worktree ')).map((line) => line.slice(9).replaceAll('\\', '/'));
  return { reasons, kitWorktrees: worktrees.filter((file) => file.split('/').includes('.worktrees')).length,
    agentWorktrees: worktrees.filter((file) => file.includes('/.claude/worktrees/')).length };
}

const APPROVAL = '.sdk/init-levels.json';

function levelPlan(dir, config, levels) {
  const current = levelsOf(config);
  return { current, levels, files: prunePreview(dir, config, current, levels), configHash: manifestHash(read(dir, 'specs-driven/config.yaml')) };
}

function showLevels(stdout, plan) {
  stdout.write(`Levels L${plan.current.join(', L')} → L${plan.levels.join(', L')}\n`);
  for (const item of plan.files) stdout.write(`  ${item.action} ${item.path}\n`);
}

export function approveInitLevels(dir, value, stdout) {
  if (initPhase(dir) !== 'init') throw new UsageError('Start the init phase first.');
  const config = currentConfig(dir);
  const parsed = parseLevels(value);
  if (!parsed?.length) throw new UsageError('Use sdk init --approve-levels 1,2,3,4,5');
  const { levels } = closeLevels(parsed);
  if (levels.some((level) => !levelsOf(config).includes(level))) {
    throw new UsageError('Init only removes levels; use owner-run setup to add them.');
  }
  const plan = levelPlan(dir, config, levels);
  showLevels(stdout, plan);
  write(dir, APPROVAL, `${JSON.stringify(plan)}\n`);
  stdout.write('Owner approval recorded for this exact plan. Resume /sdk:init.\n');
}

function recordedOverlap(plan, overlaps, canonical) {
  return overlaps.some(({ id, kit }) => {
    const action = canonical[id]?.choice;
    if (action !== 'keep-both' && action !== 'replace') return false;
    return plan.rel === kit.split(' ')[0] || (plan.backup && action === 'replace')
      || ((id === 'ci' && plan.rel === '.github/workflows/specs-driven-ci.yml')
        || (id === 'pr-template' && plan.rel === '.github/PULL_REQUEST_TEMPLATE/specs-driven.md'));
  });
}

function instructionEdit(dir, config, levels) {
  const body = read(dir, 'AGENTS.md');
  const at = body.indexOf(MARKER);
  if (at < 0 || body.indexOf(MARKER, at + MARKER.length) >= 0) return null;
  const endMark = body.indexOf('<!-- specs-driven-kit:managed:end -->', at);
  const end = endMark < 0 ? body.length : endMark;
  const suffix = body.slice(at, end);
  const env = read(dir, 'scripts/commands.env');
  const commands = Object.fromEntries([...env.matchAll(/^(BUILD|TEST|LINT)_CMD=([^\r\n]*)$/gm)].map((m) => [m[1], m[2].trim()]));
  const managed = suffix
    .replace(/^(- (?:Build|Test|Lint): )`<(BUILD|TEST|LINT)_CMD>`$/gm, (_line, label, key) => {
      const value = commands[key];
      return value && !/[<`]/.test(value) ? label + '`' + value + '`' : label + 'Not configured';
    })
    .replace(/^- `<MODULE_PATH>`: module being edited\r?\n/m, '')
    .replace(/^- `<WEB_ROOT>`, `<API_ROOT>`, `<DB_ROOT>`, `<MOBILE_ROOT>`: delete lines the repo does not have\r?\n/m, () => {
      const lines = [];
      for (const [area, root] of Object.entries(config.modules || {})) {
        if (!/^[a-zA-Z0-9_-]+$/.test(area) || !/^[a-zA-Z0-9./_-]+$/.test(root) || root.startsWith('/') || root.split('/').includes('..')) continue;
        try {
          if (fs.statSync(path.join(dir, root)).isDirectory()) lines.push('- `' + root + '`: ' + area);
        } catch { /* No detected module. */ }
      }
      return lines.length ? lines.join('\n') + '\n' : '';
    })
    .replace(/^- Skills: ([\w, -]+)\. Edit them under (.*)$/m, (line, list, rest) => {
      if (levels.includes(7)) return line;
      return '- Skills: ' + list.split(', ').filter((name) => name !== 'parallel-batch').join(', ') + '. Edit them under ' + rest;
    });
  return managed === suffix ? null : body.slice(0, at) + managed + body.slice(end);
}

export async function runInit(dir, mode, stdout, mergeCanonical = () => []) {
  const config = currentConfig(dir);
  const current = levelsOf(config);
  const ready = readiness(dir, config);
  if (mode === 'plan') {
    stdout.write(`L4 readiness: ${ready.kitWorktrees} SDK worktree(s); ${ready.agentWorktrees} Claude Code worktree(s) excluded.\n`);
    if (ready.agentWorktrees) stdout.write('L4 suggestion: keep the SDK task limit separate; agree limits.sessions for SDK-managed tasks only.\n');
    if (current.includes(6) && ready.reasons.length) {
      stdout.write(`L6 is on but readiness is incomplete: ${ready.reasons.join(', ')}. Ask the owner whether to keep it. If not, propose L1–L5 (higher levels also turn off):\n`);
      const suggested = levelPlan(dir, config, current.filter((level) => level < 6));
      showLevels(stdout, suggested);
      stdout.write(`Owner approval: bash scripts/sdk init --approve-levels ${suggested.levels.join(',')}\n`);
    }
    reportInitReferences(dir, stdout);
    for (const entry of pendingOverlaps(dir, config.components || [], current)) stdout.write(`Decision required: ${entry.id} (${entry.existing.join(', ')})\n`);
    return 0;
  }
  if (initPhase(dir) !== 'init' || listChangeIds(dir).length) throw new UsageError('Start an init phase with no open kit change before applying.');
  checkedPath(dir, 'specs-driven/manifest.json');
  checkedPath(dir, 'specs-driven/pending-decisions.json');
  const pending = pendingOverlaps(dir, config.components || [], current);
  if (pending.length) throw new UsageError(`Owner decisions are pending: ${pending.map(({ id }) => id).join(', ')}`);
  const recorded = read(dir, APPROVAL);
  const approval = recorded ? JSON.parse(recorded) : null;
  const levels = approval?.levels || current;
  if (approval && (!Array.isArray(levels) || !levels.length || levels.some((level) => !current.includes(level)) || closeLevels(levels).levels.join() !== levels.join())) {
    throw new UsageError('Invalid init level approval.');
  }
  let removal = [];
  if (approval) {
    const now = levelPlan(dir, config, levels);
    if (JSON.stringify(now) !== JSON.stringify(approval)) throw new UsageError('Init level plan changed; show the owner the new plan before applying.');
    showLevels(stdout, now);
    removal = now.files.filter((item) => item.action === 'remove');
  }
  const canonical = readCanonical(dir);
  const overlaps = detectOverlaps(dir, config.components || [], levels);
  const manifest = readManifest(dir);
  const removedByOwner = new Set(readRemoved(dir));
  const { plan } = planInit(dir, options(config, levels));
  const replacements = [];
  for (const entry of overlaps) {
    if (canonical[entry.id]?.choice !== 'replace' || entry.existing.length !== 1 ||
      !['ci', 'agent-review', 'pr-template', 'codeowners', 'devcontainer'].includes(entry.id)) continue;
    const source = entry.existing[0];
    const target = plan.find((item) => item.rel === entry.kit && item.backup);
    if (!target || removedByOwner.has(target.rel)) continue;
    const sourceFile = checkedPath(dir, source);
    const targetFile = checkedPath(dir, target.rel);
    if (!fs.existsSync(sourceFile) || (sourceFile !== targetFile && fs.existsSync(targetFile)) ||
      (sourceFile === targetFile && fs.readFileSync(sourceFile, 'utf8') === target.content)) continue;
    const backup = checkedPath(dir, source + '.sdk-backup');
    if (fs.existsSync(backup)) continue;
    replacements.push({ sourceFile, targetFile, backup, target });
  }
  const guarded = plan.filter((item) => {
    if (item.linkTo || item.merge || item.keep || item.rel === 'scripts/commands.env' || removedByOwner.has(item.rel) || replacements.some(({ target }) => target.rel === item.rel)) return false;
    const own = isOwn(manifest, item.rel);
    if (!own && !recordedOverlap(item, overlaps, canonical)) return false;
    const file = checkedPath(dir, item.rel);
    if (!fs.existsSync(file)) return true;
    if (!own || manifestHash(fs.readFileSync(file)) !== manifest[item.rel]) {
      // Apply may create a newly selected canonical file, not replace project-owned content.
      // Existing non-kit files explicitly kept/replaced are handled by the bounded canonical merge.
      return false;
    }
    item.refresh = true;
    item.backup = false;
    return true;
  });
  const updatedInstruction = instructionEdit(dir, config, levels);
  const preview = [...await applyPlan(guarded, { dryRun: true }), ...mergeCanonical(dir, { dryRun: true })];
  for (const { target, sourceFile } of replacements) preview.push({ action: 'replace', path: target.rel, note: `original backed up from ${path.relative(dir, sourceFile)}` });
  const referenceEdits = managedReferenceEdits(dir, manifest, selectedTools(config));
  for (const [file] of referenceEdits) preview.push({ action: 'refresh managed command reference in', path: file });
  if (updatedInstruction) preview.push({ action: 'update managed placeholders in', path: 'AGENTS.md' });
  stdout.write('Init apply plan:\n');
  for (const entry of preview) if (!['unchanged','skip','would-skip'].includes(entry.action)) stdout.write(`  ${entry.action} ${entry.path}${entry.note ? `: ${entry.note}` : ''}\n`);
  const result = [...await applyPlan(guarded, {}), ...mergeCanonical(dir, { dryRun: false })];
  for (const { sourceFile, targetFile, backup, target } of replacements) {
    fs.copyFileSync(sourceFile, backup, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(backup, 0o600);
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, target.content, { flag: targetFile === sourceFile ? 'w' : 'wx' });
    if (sourceFile !== targetFile) fs.unlinkSync(sourceFile);
    result.push({ action: 'replace', path: target.rel });
  }
  if (updatedInstruction) {
    write(dir, 'AGENTS.md', updatedInstruction);
    result.push({ action: 'update', path: 'AGENTS.md' });
  }
  for (const [file, next] of referenceEdits) {
    if (manifestHash(read(dir, file)) !== manifest[file]) continue;
    write(dir, file, next);
    result.push({ action: 'update', path: file });
  }
  for (const item of removal) {
    const file = checkedPath(dir, item.path);
    fs.unlinkSync(file);
    const parent = path.dirname(file);
    if (file.endsWith('/SKILL.md') && /\/skills\//.test(item.path) && !fs.readdirSync(parent).length) fs.rmdirSync(parent);
  }
  if (approval) {
    const before = read(dir, 'specs-driven/config.yaml');
    const line = `levels: [${levels.join(', ')}]`;
    const next = /^levels:.*$/m.test(before) ? before.replace(/^levels:.*$/m, line) : `${before.trimEnd()}\n${line}\n`;
    if (next !== before) write(dir, 'specs-driven/config.yaml', next);
    fs.unlinkSync(checkedPath(dir, APPROVAL));
  }
  const candidates = plan.filter(({ linkTo, merge, rel }) => !linkTo && !merge && (isOwn(manifest, rel) || guarded.some((item) => item.rel === rel) || replacements.some(({ target }) => target.rel === rel)));
  recordManifest(dir, candidates);
  writePending(dir, pendingOverlaps(dir, config.components || [], levels));
  reportInitReferences(dir, stdout);
  for (const [id, choice] of Object.entries(canonical)) stdout.write(`Decision: ${id}=${choice.choice}\n`);
  for (const file of removedByOwner) stdout.write(`Removed by owner: ${file}\n`);
  for (const [id, accepted] of Object.entries(readAccepted(dir))) stdout.write(`Recorded exception: ${id}: ${accepted.reason}\n`);
  stdout.write(`Applied ${result.filter((entry) => !['unchanged','skip'].includes(entry.action)).length} file change(s); removed ${removal.length}. Git index unchanged.\n`);
  return 0;
}

const SLASH_MIGRATIONS = {
  '/fix': '/sdk:fix', '/execute-plan': '/sdk:code', '/openspec-apply-change': '/sdk:code',
  '/openspec-archive-change': '/sdk:done', '/openspec-proposal': '/sdk:new',
};

function gitDocs(dir) {
  return [...new Set(git(dir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0'))].filter((file) =>
    /\.md$/i.test(file) && !/(?:^|\/)(?:\.worktrees|worktrees|node_modules|apps|\.git)\//.test(file));
}

function staleScan(dir) {
  const deleted = git(dir, 'diff', 'HEAD', '--no-renames', '--diff-filter=D', '--name-only', '-z').split('\0').filter(Boolean);
  const removed = deleted.flatMap((file) => {
    const names = file.match(/(?:^|\/)commands\/([a-zA-Z0-9_/-]+)\.md$/)?.[1]?.replace('/', ':')
      || file.match(/(?:^|\/)skills\/([a-zA-Z0-9_-]+)\/SKILL\.md$/)?.[1];
    if (!names) return [];
    return [{ file, command: '/' + names }];
  });
  if (!removed.length) return { refs: [], docs: new Map(), orphans: [] };
  const docs = new Map();
  for (const file of gitDocs(dir).filter((file) => !deleted.includes(file))) {
    try {
      if (fs.statSync(checkedPath(dir, file)).size > 1_048_576) continue;
      docs.set(file, read(dir, file));
    } catch { /* Missing or unsafe path. */ }
  }
  const refs = [];
  for (const [file, body] of docs) {
    for (const def of removed) {
      const escaped = def.command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (body.includes(def.file) || new RegExp('(^|[\\s`"\x27(])' + escaped + '(?![\\w/:-])', 'm').test(body)) {
        refs.push({ file, oldPath: def.file, command: def.command });
      }
    }
  }
  const historical = removed.map(({ file }) => git(dir, 'show', 'HEAD:' + file));
  const orphans = [];
  for (const file of docs.keys()) {
    const skill = file.match(/(?:^|\/)skills\/(methodology\/[\w/-]+)\/SKILL\.md$/)?.[1];
    if (!skill) continue;
    const refers = (body) => body.includes(skill) || body.includes(file);
    if (historical.some(refers) && ![...docs].some(([other, body]) => other !== file && refers(body))) orphans.push(file);
  }
  return { refs, docs, orphans };
}

export function staleInitReferences(dir) {
  return staleScan(dir).refs;
}

function reportInitReferences(dir, stdout) {
  const { refs, orphans } = staleScan(dir);
  for (const { file, command } of refs) stdout.write(`stale reference: ${file}: ${command}\n`);
  for (const file of orphans) stdout.write(`orphaned skill candidate (owner review): ${file}\n`);
}

function managedReferenceEdits(dir, manifest, tools) {
  if (!tools.includes('claude')) return [];
  const { refs, docs } = staleScan(dir);
  const edits = new Map();
  for (const { file, command } of refs) {
    const replacement = SLASH_MIGRATIONS[command];
    if (!replacement || !isOwn(manifest, file) || !file.startsWith('.claude/')) continue;
    const current = docs.get(file);
    if (manifestHash(current) !== manifest[file]) continue;
    const newDoc = '.claude/commands/sdk/' + replacement.split(':')[1] + '.md';
    if (!fs.existsSync(checkedPath(dir, newDoc))) continue;
    const source = edits.get(file) || current;
    const next = source.replaceAll('`' + command + '`', '`' + replacement + '`');
    if (next !== current) edits.set(file, next);
  }
  return [...edits];
}

const VERIFY_GATES = { BUILD_CMD: 'build', TEST_CMD: 'test', TYPECHECK_CMD: 'typecheck', LINT_CMD: 'lint', FORMAT_CMD: 'format' };
const PACKAGE = /^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/;
const SCRIPT = { build: /^build(?::[\w-]+)*$/, test: /^test(?::[\w-]+)*$/, typecheck: /^(?:typecheck|type-check|check:types)$/, lint: /^lint(?::[\w-]+)*$/, format: /^(?:format:check|check:format)$/ };

function verificationCandidate(gate, command) {
  if (!/^[a-zA-Z0-9@_./: -]+$/.test(command)) return false;
  const normalized = command.trim().replace(/ +/g, ' ');
  const standard = {
    typecheck: ['npx --no-install tsc --noEmit', 'yarn exec tsc --noEmit', 'bun run tsc --noEmit', 'mypy .'],
    lint: ['ruff check .', 'go vet ./...', 'golangci-lint run', 'flutter analyze'],
    test: ['npx --no-install vitest run', 'pytest', 'go test ./...', 'flutter test', 'mvn test', './gradlew test'],
    build: ['go build ./...', 'mvn -DskipTests package', './gradlew build'],
    format: ['ruff format --check .', 'npx --no-install prettier --check .'],
  };
  if (standard[gate]?.includes(normalized)) return true;
  const [tool, ...args] = normalized.split(' ');
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(tool)) return false;
  if (tool === 'pnpm' && args[0] === '--filter') {
    if (!PACKAGE.test(args[1] || '')) return false;
    args.splice(0, 2);
  }
  if (tool === 'pnpm' && gate === 'typecheck' && args.join(' ') === 'exec tsc --noEmit') return true;
  if (tool === 'pnpm' && gate === 'format' && ['exec prettier --check .', 'exec biome format .'].includes(args.join(' '))) return true;
  if (args[0] === 'run') args.shift();
  else if (tool === 'npm' && args[0] !== 'test') return false;
  return args.length === 1 && SCRIPT[gate].test(args[0]);
}

export function verifyInitCommand(dir, pair, stdout, stderr) {
  if (initPhase(dir) !== 'init') throw new UsageError('Start the init phase before verifying a candidate.');
  const index = pair.indexOf('=');
  const key = index < 0 ? '' : pair.slice(0, index);
  const value = index < 0 ? '' : pair.slice(index + 1).trim();
  const gate = Object.hasOwn(VERIFY_GATES, key) ? VERIFY_GATES[key] : '';
  if (!gate || !verificationCandidate(gate, value)) throw new UsageError('Unsupported init verification candidate. Use a check-only package script without chained commands, or leave it blank for owner review.');
  const file = checkedPath(dir, 'scripts/ci-gates.sh');
  if (!fs.existsSync(file)) throw new UsageError('CI gate not installed at this level.');
  const result = spawnSync('bash', [file, gate], { cwd: dir, env: { ...process.env, [key]: value },
    encoding: 'utf8', timeout: 120_000, maxBuffer: 1_048_576 });
  if (result.stdout) stdout.write(result.stdout);
  if (result.stderr) stderr.write(result.stderr);
  if (result.error) stderr.write(`${result.error.message}\n`);
  if (result.status === 0) stdout.write(`Verified ${key}. It has not been written.\n`);
  return result.status === 0 ? 0 : 1;
}
