import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { MARKER, WORKSPACE } from './constants.js';
import { readConfig } from './config.js';
import { readCanonical, readManifest, readRemoved, REVIEW_FILES } from './prune.js';
import { ALL_LEVELS, levelsOf } from './levels.js';
import { activeModules } from './modules.js';

// Things the repo may already have that do the same job as a kit file.
// Detection is by path and a few cheap content checks. Semantics are left to the agent.
export const CHOICES = ['keep-theirs', 'replace', 'keep-both'];

function read(dir, rel) {
  try {
    return fs.readFileSync(path.join(dir, rel), 'utf8');
  } catch {
    return '';
  }
}

function isFile(dir, rel) {
  try {
    return fs.statSync(path.join(dir, rel)).isFile();
  } catch {
    return false;
  }
}

function isDir(dir, rel) {
  try {
    return fs.statSync(path.join(dir, rel)).isDirectory();
  } catch {
    return false;
  }
}

function listDir(dir, rel) {
  try {
    return fs.readdirSync(path.join(dir, rel)).sort();
  } catch {
    return [];
  }
}

function existingFiles(dir, rels) {
  return rels.filter((rel) => isFile(dir, rel));
}

// Read directory entries rather than stat'ing spelling variants of the same
// path: on a case-folding filesystem all variants would appear to exist.
function prTemplates(dir) {
  const locations = ['.github', '.', 'docs'];
  const rank = (rel) => rel.startsWith('.github/') ? 0 : rel.startsWith('docs/') ? 2 : 1;
  const tracked = gitOutput(dir, ['ls-files', '-z', '--', ...locations.map((base) => `:(icase,literal)${base === '.' ? '' : `${base}/`}pull_request_template.md`)]).split('\0').filter(Boolean);
  const trackedPr = tracked.filter((rel) => /^(?:(?:\.github|docs)\/)?pull_request_template\.md$/i.test(rel) && isFile(dir, rel));
  const canonicalCase = new Set(trackedPr.map((rel) => rel.toLowerCase()));
  const files = [
    ...trackedPr,
    ...locations.flatMap((base) => listDir(dir, base)
      .filter((name) => /^pull_request_template\.md$/i.test(name))
      .map((name) => base === '.' ? name : `${base}/${name}`)
      .filter((rel) => !canonicalCase.has(rel.toLowerCase()))),
  ];
  return [...new Set(files)]
    .filter((rel) => isFile(dir, rel) && !read(dir, rel).includes(MARKER))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function gitOutput(dir, args) {
  const output = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return output.status === 0 ? output.stdout : '';
}

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function nativeHooksActive(dir) {
  const configured = gitOutput(dir, ['config', '--path', '--get', 'core.hooksPath']).trim();
  return Boolean(configured) && path.resolve(dir, configured) === path.join(path.resolve(dir), '.githooks');
}

export function usesClaudeAction(text) {
  return /^\s*(?:-\s+)?uses:\s*['"]?anthropics\/claude-code-action@[^\s#'"]+/m.test(text);
}

function userNativeHooks(dir, manifest) {
  return nativeHooksActive(dir) &&
    ![path.join(dir, 'node_modules', '.bin', 'lefthook'), ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map((entry) => path.resolve(dir, entry, 'lefthook'))].some(executable) &&
    ['.githooks/pre-commit', '.githooks/pre-push'].some((rel) => isFile(dir, rel) && !Object.hasOwn(manifest, rel));
}

function packageJson(dir) {
  try {
    return JSON.parse(read(dir, 'package.json') || '{}');
  } catch {
    return {};
  }
}

const TEST_COMMAND = /\b(npm (run )?(test|ci|lint)|pnpm (?:(?:--filter|-F)(?:=|[ \t]+)(?:'[^']+'|"[^"]+"|[^ \t\n]+)[ \t]+)*(?:(?:run )?(?:test|lint|install)|exec (?:vitest|jest|tsc))|yarn (test|lint)|bun test|pytest|go test|mvn|gradlew?|cargo test|flutter test|phpunit|rspec|dotnet test|make test|tox|ruff|eslint)\b/;

function workflowFiles(dir) {
  return listDir(dir, '.github/workflows').filter((name) => /\.ya?ml$/.test(name)).map((name) => `.github/workflows/${name}`);
}

function kitWorkflow(text) {
  return text.includes('scripts/ci-gates.sh') || text.includes('specs-driven-kit') || text.includes('specs-driven/');
}

function overlapList(dir, decided) {
  const list = [];
  const manifest = readManifest(dir);
  const add = (entry) => list.push({ needsDecision: true, ...entry });

  // One instruction file for agents.
  const instructionExisting = [];
  for (const rel of ['AGENTS.md', 'CLAUDE.md']) {
    if (isFile(dir, rel) && !read(dir, rel).includes(MARKER)) instructionExisting.push(rel);
  }
  const legacy = existingFiles(dir, ['.cursorrules', '.windsurfrules', '.clinerules', 'GEMINI.md', '.github/copilot-instructions.md']);
  if (instructionExisting.length || legacy.length) {
    const both = instructionExisting.length === 2;
    add({
      id: 'instructions',
      purpose: 'Agent instructions (AGENTS.md / CLAUDE.md / .cursorrules)',
      kit: 'AGENTS.md',
      existing: [...instructionExisting, ...legacy],
      recommend: legacy.length && !instructionExisting.length ? 'keep-both' : 'keep-theirs',
      reason: both
        ? 'CLAUDE.md and AGENTS.md both hold your own text: merge the shared rules into AGENTS.md, keep CLAUDE.md as the one-line @AGENTS.md pointer. setup appends the kit block to your files and never rewrites your text.'
        : legacy.length && !instructionExisting.length
          ? 'Tool-specific rule files stay as they are; the kit writes its own AGENTS.md. Move shared rules into AGENTS.md later so one file is the source.'
          : 'setup appends the kit block to your file and keeps your text; the agent merges duplicate rules.',
    });
  }

  // Pull request template.
  const pr = prTemplates(dir);
  const prDir = listDir(dir, '.github').filter((name) => /^pull_request_template$/i.test(name)).flatMap((name) => {
    const base = `.github/${name}`;
    return listDir(dir, base).filter((entry) => /\.md$/i.test(entry) && entry.toLowerCase() !== 'specs-driven.md')
      .map((entry) => `${base}/${entry}`).filter((rel) => isFile(dir, rel));
  });
  if (pr.length || prDir.length) {
    add({
      id: 'pr-template',
      purpose: 'Pull request template',
      kit: '.github/PULL_REQUEST_TEMPLATE.md',
      existing: [...pr, ...prDir],
      recommend: 'keep-theirs',
      reason: 'GitHub offers one default template; two files with different names fight. Keep yours and add the kit checklist (plan, tests, evidence) to it.',
    });
  }

  // CI.
  const ci = workflowFiles(dir).filter((rel) => {
    const text = read(dir, rel);
    if (decided.ci?.path === rel) return true;
    return !kitWorkflow(text) && !/agent-(ready|review)/.test(rel) && TEST_COMMAND.test(text);
  });
  if (ci.length) {
    add({
      id: 'ci',
      levels: [5],
      purpose: 'CI workflow (tests, lint, build)',
      kit: '.github/workflows/ci.yml',
      existing: ci,
      recommend: 'keep-theirs',
      reason: 'Adding the kit workflow means two CI runs per PR. Keep yours and add the kit gates as steps: `bash scripts/ci-gates.sh test`, the secret scan `uses: ./.github/actions/gitleaks` (checkout with fetch-depth 0, `with: base-ref: ${{ github.event.pull_request.base.ref }}`), and semgrep.',
    });
  }

  // Existing Claude workflows may also review PRs. Don't add another one
  // without an explicit decision. The manifest distinguishes our own action.
  const reviewerRel = '.github/workflows/agent-review.yml';
  const reviewers = workflowFiles(dir).filter((rel) => (!Object.hasOwn(manifest, rel) || decided['agent-review']?.path === rel) && usesClaudeAction(read(dir, rel)));
  if (reviewers.length) {
    add({
      id: 'agent-review',
      levels: [5],
      purpose: 'Claude Code review workflow',
      kit: reviewerRel,
      existing: reviewers,
      recommend: 'keep-theirs',
      reason: 'Keep your existing Claude action and have its review prompt read REVIEW.md instead of installing a second reviewer.',
    });
  }

  // Git hooks.
  const hooks = [];
  if (userNativeHooks(dir, manifest)) hooks.push('.githooks/');
  if (isDir(dir, '.husky')) hooks.push('.husky/');
  if (isFile(dir, '.pre-commit-config.yaml')) hooks.push('.pre-commit-config.yaml');
  const pkg = packageJson(dir);
  if (pkg['simple-git-hooks']) hooks.push('package.json#simple-git-hooks');
  if (pkg['lint-staged'] || isFile(dir, '.lintstagedrc') || isFile(dir, '.lintstagedrc.json')) hooks.push('lint-staged config');
  // Your own lefthook.yml is no overlap: setup keeps it and adds `extends: scripts/lefthook-sdk.yml`.
  if (hooks.length) {
    add({
      id: 'hooks',
      levels: [5],
      purpose: 'Git hooks (pre-commit / pre-push)',
      kit: '.githooks/ and lefthook.yml',
      existing: hooks,
      recommend: 'keep-theirs',
      reason: 'Use a single core.hooksPath integration. Keep yours and call `bash scripts/pre-commit.sh` from pre-commit and `bash scripts/ci-gates.sh test` from pre-push.',
    });
  }

  // Contributor docs.
  const docs = existingFiles(dir, ['CONTRIBUTING.md', '.github/CONTRIBUTING.md', 'docs/CONTRIBUTING.md', 'DEVELOPMENT.md', 'docs/DEVELOPMENT.md', 'PLAYBOOK.md', 'docs/PLAYBOOK.md']);
  if (docs.length) {
    add({
      id: 'playbook',
      purpose: 'Contributor guide / playbook',
      kit: 'specs-driven/PLAYBOOK.md',
      existing: docs,
      recommend: 'keep-both',
      reason: 'Different scope: yours tells people how to contribute, the kit playbook tells agents the spec flow. Keep both and link yours to specs-driven/PLAYBOOK.md.',
      needsDecision: false,
    });
  }

  // Dev container.
  const dev = existingFiles(dir, ['.devcontainer.json']);
  const devMain = '.devcontainer/devcontainer.json';
  if (isFile(dir, devMain) && !read(dir, devMain).includes('SDK_FIREWALL')) dev.unshift(devMain);
  for (const sub of listDir(dir, '.devcontainer')) {
    if (isFile(dir, `.devcontainer/${sub}/devcontainer.json`)) dev.push(`.devcontainer/${sub}/devcontainer.json`);
  }
  if (dev.length) {
    add({
      id: 'devcontainer',
      module: 'devcontainer',
      purpose: 'Dev container',
      kit: '.devcontainer/devcontainer.json',
      existing: dev,
      recommend: 'keep-theirs',
      reason: 'Never overwrite a working container. Keep yours and add `runArgs --cap-add=NET_ADMIN`, `SDK_FIREWALL` in containerEnv, and `postStartCommand: bash .devcontainer/init-firewall.sh`.',
    });
  }

  // Code owners. GitHub reads .github/CODEOWNERS first, so the kit file would shadow a root one.
  const owners = existingFiles(dir, ['CODEOWNERS', 'docs/CODEOWNERS']);
  if (isFile(dir, '.github/CODEOWNERS') && !read(dir, '.github/CODEOWNERS').includes('specs-driven')) owners.unshift('.github/CODEOWNERS');
  if (owners.length) {
    add({
      id: 'codeowners',
      purpose: 'Code owners',
      kit: '.github/CODEOWNERS',
      existing: owners,
      recommend: 'keep-theirs',
      reason: owners.some((rel) => !rel.startsWith('.github/'))
        ? 'GitHub reads .github/CODEOWNERS before a root CODEOWNERS, so the kit file would silently replace yours. Keep yours and add the kit lines (specs-driven/config.yaml, .github/workflows/).'
        : 'Keep yours and add the kit lines (specs-driven/config.yaml, .github/workflows/).',
    });
  }

  // Style and lint config: the kit adds none, but its gates must call yours.
  const style = existingFiles(dir, ['.editorconfig', '.prettierrc', '.prettierrc.json', 'prettier.config.js', 'eslint.config.js', 'eslint.config.mjs', '.eslintrc', '.eslintrc.json', '.eslintrc.js', '.eslintrc.cjs', 'biome.json', 'ruff.toml', '.golangci.yml', '.flake8', 'tsconfig.json']);
  if (style.length) {
    add({
      id: 'style',
      purpose: 'Editor and lint config',
      kit: 'scripts/commands.env',
      existing: style,
      recommend: 'keep-theirs',
      reason: 'The kit installs no lint config. Its gates run the commands in scripts/commands.env, so point those at your tools.',
      needsDecision: false,
    });
  }
  return list;
}

// Overlaps of an optional module only matter when that module is on, and overlaps of a
// level only when that level is on (the kit adds no rival file otherwise).
export function detectOverlaps(dir, components, levels) {
  const config = components && levels ? null : readConfig(dir);
  const enabledLevels = levels || levelsOf(config) || ALL_LEVELS;
  const removed = readRemoved(dir);
  const on = activeModules(components || config?.components || [], enabledLevels, removed);
  const decided = readCanonical(dir);
  return overlapList(dir, decided)
    .filter((entry) => (entry.id !== 'agent-review' || !removed.includes(REVIEW_FILES[0])) && (!entry.module || on.includes(entry.module)) && (!entry.levels || entry.levels.some((level) => enabledLevels.includes(level)))).map((entry) => ({ ...entry, decision: decided[entry.id]?.choice || '' }));
}

// Decided overlaps whose choice changes what setup writes or checks.
export function canonicalChoice(dir, id) {
  const entry = readCanonical(dir)[id];
  return entry && CHOICES.includes(entry.choice) ? entry : null;
}

export function decide(dir, pairs, components, levels) {
  const overlaps = new Map(detectOverlaps(dir, components, levels).map((entry) => [entry.id, entry]));
  const decisions = {};
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    const id = at === -1 ? pair : pair.slice(0, at);
    const choice = at === -1 ? '' : pair.slice(at + 1);
    if (!CHOICES.includes(choice)) throw new Error(`Unknown choice for ${id}: "${choice}". Use ${CHOICES.join(', ')}.`);
    const overlap = overlaps.get(id);
    if (!overlap) throw new Error(`No overlap named ${id} in this repo. Run: bash scripts/sdk audit`);
    decisions[id] = { choice, path: choice === 'keep-theirs' ? overlap.existing[0] : overlap.kit.split(' ')[0] };
  }
  return decisions;
}

// Overlaps setup could not settle on its own. Setup never asks about them: it keeps the
// user's files (keep-theirs) and writes them here; /sdk:init asks the owner in chat
// and settles each one with `sdk decide`, which removes it from this file.
export const PENDING = path.join(WORKSPACE, 'pending-decisions.json');

const EFFECTS = {
  'keep-theirs': 'Keep your file as the one in use; the kit file is not added. The agent merges the kit content into yours.',
  replace: 'Use the kit file; yours is kept as <file>.sdk-backup.',
  'keep-both': 'Keep yours and add the kit file next to it.',
};

export function pendingOverlaps(dir, components, levels) {
  return detectOverlaps(dir, components, levels).filter((entry) => entry.needsDecision && !entry.decision);
}

export function readPending(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, PENDING), 'utf8'));
    return Array.isArray(parsed.pending) ? parsed.pending : [];
  } catch {
    return [];
  }
}

function writePendingList(dir, list) {
  const file = path.join(dir, PENDING);
  if (!list.length) {
    fs.rmSync(file, { force: true });
    return;
  }
  const body = {
    version: 1,
    note: 'Written by sdk setup. Run /sdk:init in your agent to settle these; `bash scripts/sdk decide <id>=<choice>` removes an entry.',
    pending: list,
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
}

export function writePending(dir, overlaps) {
  writePendingList(
    dir,
    overlaps.map((entry) => ({
      id: entry.id,
      category: entry.purpose,
      existing: entry.existing,
      kit: entry.kit,
      recommend: entry.recommend,
      reason: entry.reason,
      options: CHOICES.map((choice) => ({ choice, effect: EFFECTS[choice] })),
      applied: entry.id === 'instructions'
        ? 'keep-theirs (provisional): your files stay; only the non-destructive kit block was appended where it already is'
        : 'keep-theirs (provisional): setup did not add the kit file or touch yours until you decide',
      decide: `bash scripts/sdk decide ${entry.id}=<keep-theirs|replace|keep-both>`,
    })),
  );
}

export function clearPending(dir, ids) {
  const left = readPending(dir).filter((entry) => !ids.includes(entry.id));
  if (fs.existsSync(path.join(dir, PENDING))) writePendingList(dir, left);
}

// The choice in force for an overlap: the recorded decision, or keep-theirs while it is pending.
export function effectiveChoice(dir, id, components, levels) {
  const decided = readCanonical(dir)[id];
  if (decided && CHOICES.includes(decided.choice)) return decided;
  const pending = pendingOverlaps(dir, components, levels).find((entry) => entry.id === id);
  return pending ? { choice: 'keep-theirs', path: pending.existing[0], pending: true } : null;
}
