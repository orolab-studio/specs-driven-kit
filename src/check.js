import fs from 'node:fs';
import path from 'node:path';
import { readConfig, selectedTools } from './config.js';
import { DEVCONTAINER_FILES, REVIEW_FILES, devcontainerDisabled, readAccepted, readCanonical, readRemoved } from './prune.js';
import { nativeHooksActive, pendingOverlaps, usesClaudeAction } from './overlaps.js';
import { enabledModules, moduleChecks, moduleReadFiles } from './modules.js';
import { CORE_SKILLS, DEFAULT_MODULES, LEGACY_SKILLS, MARKER, WORKSPACE } from './constants.js';
import { featureMapDrift } from './feature-map.js';
import { staleHotfixes } from './fix.js';
import { ALL_LEVELS, levelsOf } from './levels.js';
import { mcpRel, ruleRel, skillPath, skillRoot } from './layout.js';
import { commandRel } from './scaffold.js';
import { boundarySuggestion, detectStack, mutationSuggestion } from './stack.js';

const OPTIONAL_PLACEHOLDER_KEYS = new Set(['MUTATION_CMD', 'MUTATION_SCORE_REGEX', 'BOUNDARY_CMD']);

const SECRET = /AKIA[0-9A-Z]{16}|BEGIN (?:RSA |OPENSSH )?PRIVATE KEY|postgres:\/\/[^:]+:[^@]+@/i;

function exists(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

function read(dir, rel) {
  const file = path.join(dir, rel);
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8');
}

function item(id, ok, rel, detail) {
  return { id, ok, path: rel || '', detail: detail || '' };
}

// Checks that belong to levels (src/levels.js): any one of them on keeps the check; otherwise n/a.
const CHECK_LEVELS = {
  guard: [2],
  'guard-tests': [6],
  gitleaks: [5],
  'ci-gates': [3],
  'pre-commit': [5],
  'git-hooks': [5],
  ci: [5],
  ruleset: [5],
  'ruleset-api': [5],
  hooks: [2],
  notify: [7],
  'worktree-new': [4],
  'worktree-prune': [4],
  'skill:parallel-batch': [7],
  mutation: [6],
  boundary: [8],
  'agent-ready': [8],
  'agent-review': [5],
  'review-cap': [5],
  'agent-prompt': [8],
  'feature-map-drift': [8],
};

function atLevels(items, levels) {
  return items.map((entry) => {
    const rule = CHECK_LEVELS[entry.id];
    if (!rule || rule.some((level) => levels.includes(level))) return entry;
    return item(entry.id, true, entry.path, `n/a (L${rule[0]} is off. Add: bash scripts/sdk level add ${rule[0]})`);
  });
}

function hookFile(name) {
  if (name === 'claude') return '.claude/settings.json';
  if (name === 'kiro') return path.join('.kiro', 'hooks', 'guard.json');
  if (name === 'codex') return path.join('.codex', 'hooks.json');
  return path.join('.cursor', 'hooks.json');
}

function lefthookWired(text) {
  return text.includes('scripts/pre-commit.sh') && /pre-push:[\s\S]*ci-gates\.sh\s+test/.test(text);
}

function nativeHooksWired(dir) {
  const pre = read(dir, path.join('.githooks', 'pre-commit'));
  const push = read(dir, path.join('.githooks', 'pre-push'));
  return pre.includes('scripts/pre-commit.sh') && /ci-gates\.sh["']?\s+test\b/.test(push);
}

function hookLayerOk(dir) {
  if (nativeHooksActive(dir)) return nativeHooksWired(dir);
  const lefthook = read(dir, 'lefthook.yml');
  if (/^\s*-?\s*scripts\/lefthook-sdk\.yml/m.test(lefthook) || /extends:.*scripts\/lefthook-sdk\.yml/.test(lefthook)) return lefthookWired(read(dir, 'scripts/lefthook-sdk.yml'));
  if (lefthook.trim()) return lefthookWired(lefthook);
  return nativeHooksWired(dir);
}

function ciMissingPieces(text) {
  const pieces = [
    ['scripts/ci-gates.sh', 'ci-gates.sh'],
    ['uses: ./.github/actions/gitleaks', './.github/actions/gitleaks'],
    ['semgrep ci --config p/default', 'semgrep ci'],
    ['semgrep==1.188.0', 'semgrep==1.188.0'],
    ['dependency-review-action', 'actions/dependency-review-action@bbc44d14a204704ccc493733616cd1e93a0321ec'],
    ['permissions:', 'permissions:'],
  ];
  return pieces.filter(([, needle]) => !text.includes(needle)).map(([label]) => label);
}

function ciReady(text) {
  return (
    text.includes('ci-gates.sh') &&
    text.includes('./.github/actions/gitleaks') &&
    text.includes('semgrep ci') &&
    text.includes('p/default') &&
    text.includes('semgrep==1.188.0') &&
    text.includes('actions/dependency-review-action@bbc44d14a204704ccc493733616cd1e93a0321ec') &&
    text.includes('permissions:')
  );
}

function ciWorkflow(dir) {
  const primaryRel = path.join('.github', 'workflows', 'ci.yml');
  const altRel = path.join('.github', 'workflows', 'specs-driven-ci.yml');
  const primary = read(dir, primaryRel);
  const alt = read(dir, altRel);
  if (ciReady(primary)) return { text: primary, rel: primaryRel };
  if (ciReady(alt)) return { text: alt, rel: altRel };
  return { text: primary || alt, rel: primary ? primaryRel : altRel };
}

// A file the owner chose to keep (keep-theirs) stands in for the kit file.
function theirs(canonical, id) {
  const entry = canonical[id];
  return entry?.choice === 'keep-theirs' && entry.path ? entry.path : '';
}

function hookReady(dir, name) {
  const text = read(dir, hookFile(name));
  if (name === 'claude') return text.includes('scripts/guard.sh') && text.includes('Read(./.env');
  if (name === 'kiro') return text.includes('scripts/guard.sh');
  if (name === 'codex') return text.includes('scripts/guard.sh codex');
  return text.includes('scripts/guard.sh cursor');
}

function skillLinksMatch(dir, tools) {
  const canonical = path.join(dir, skillRoot(tools[0]));
  if (!fs.existsSync(canonical) || fs.lstatSync(canonical).isSymbolicLink()) return false;
  const names = CORE_SKILLS.filter((name) => fs.existsSync(path.join(canonical, name, 'SKILL.md')));
  if (names.length === 0) return false;
  for (const tool of tools.slice(1)) {
    const root = path.join(dir, skillRoot(tool));
    if (root === canonical) continue;
    for (const name of names) {
      const entry = path.join(root, name);
      let stat;
      try {
        stat = fs.lstatSync(entry);
      } catch {
        return false;
      }
      if (stat.isSymbolicLink() && fs.readlinkSync(entry) !== path.relative(root, path.join(canonical, name))) return false;
    }
  }
  return true;
}

// These are process conventions rather than security gates. Acknowledging one
// must never waive secret scanning, CI, approvals, workspace validity, or unsafe
// authentication settings. Match the specific observed result, not only its ID.
export function canAccept(entry) {
  return !entry.ok && ['one-agent', 'skill-links', 'worktree-doc', 'draft-pr', 'feature-map'].includes(entry.id);
}

export function evaluate(dir, { includeAccepted = true } = {}) {
  const config = readConfig(dir);
  const items = [];
  if (!config) {
    items.push(item('config', false, `${WORKSPACE}/config.yaml`, 'not initialized'));
    return { ok: false, tool: null, items };
  }
  // Pending overlaps count as keep-theirs (what setup did) until /sdk:init settles them.
  const pending = pendingOverlaps(dir, config.components || []);
  const canonical = { ...readCanonical(dir) };
  for (const entry of pending) canonical[entry.id] = { choice: 'keep-theirs', path: entry.existing[0] };
  items.push(
    item(
      'decisions',
      pending.length === 0,
      pending.length ? `${WORKSPACE}/pending-decisions.json` : '',
      pending.length ? `${pending.length} file overlap(s) to settle (${pending.map((entry) => entry.id).join(', ')}): run /sdk:init` : '',
    ),
  );
  const tools = selectedTools(config);
  const tool = tools[0] || config.tool;
  const instruction = 'AGENTS.md';
  const instructionText = read(dir, instruction);
  const playbook = read(dir, path.join(WORKSPACE, 'PLAYBOOK.md'));
  items.push(item('instruction', instructionText.includes(MARKER) && instructionText.includes('## Commands'), instruction));

  const areas = config.areas?.length ? config.areas : [];
  if (areas.length === 0) items.push(item('rules', false, '', 'config has no areas'));
  for (const name of tools) {
    for (const area of areas) {
      if (name === 'codex' && (!config.modules?.[area] || config.modules[area] === '.')) continue;
      const rel = ruleRel(name, area, { ...DEFAULT_MODULES, ...(config.modules || {}) });
      const text = read(dir, rel);
      items.push(item(`rule:${name}:${area}`, text.includes(MARKER) && text.includes('Error this prevents'), rel));
    }
  }

  for (const name of CORE_SKILLS) {
    const rel = skillPath(tools[0] || tool, name);
    items.push(item(`skill:${name}`, read(dir, rel).includes(`name: ${name}`), rel));
  }
  items.push(item('skill-links', skillLinksMatch(dir, tools), skillRoot(tools[0] || tool)));
  items.push(item('playbook', playbook.includes('Approved-by') && playbook.includes('Tier'), `${WORKSPACE}/PLAYBOOK.md`));
  const governance = read(dir, 'GOVERNANCE.md');
  items.push(
    item(
      'governance',
      governance.includes('One primary agent') && governance.includes('Additional tools') && governance.includes('DATA') && governance.includes('personal'),
      'GOVERNANCE.md',
    ),
  );
  items.push(item('workspace', exists(dir, path.join(WORKSPACE, 'changes')), `${WORKSPACE}/changes`));

  const claude = read(dir, 'CLAUDE.md');
  const kiro = read(dir, path.join('.kiro', 'steering', 'product.md'));
  const conflicts = [];
  if (!instructionText.includes(MARKER)) conflicts.push(instruction);
  if ((tools.includes('claude') && !claude.includes('@AGENTS.md')) || claude.includes('## Commands')) conflicts.push('CLAUDE.md');
  if (tools.includes('kiro') && (!kiro.includes('AGENTS.md') || kiro.includes('## Commands'))) conflicts.push('.kiro/steering/product.md');
  const copilotRel = '.github/copilot-instructions.md';
  const copilot = read(dir, copilotRel).trim();
  // A single explicit pointer to AGENTS.md is not a second set of instructions.
  if (copilot && !/^(?:@AGENTS\.md|\[AGENTS\.md\]\(\.\.\/AGENTS\.md\))$/.test(copilot)) conflicts.push(copilotRel);
  items.push(item('one-agent', !conflicts.length, 'AGENTS.md', conflicts.length ? `review independently maintained instructions: ${conflicts.join(', ')}` : ''));

  // Optional modules (src/modules.js) bring their own checks; off modules report n/a.
  const enabled = enabledModules(config, dir);
  const moduleCtx = { dir, tools, config, playbook, theirs: (id) => theirs(canonical, id) };
  items.push(...moduleChecks(enabled, moduleCtx));
  const moduleFiles = moduleReadFiles(enabled, moduleCtx);
  const secretBlob = [...moduleFiles.map((rel) => read(dir, rel)), read(dir, path.join('.github', 'workflows', 'agent-ready.yml'))].join('\n');
  items.push(item('secrets', !SECRET.test(secretBlob), '', SECRET.test(secretBlob) ? 'secret pattern found' : ''));

  const pr =
    exists(dir, path.join('.github', 'PULL_REQUEST_TEMPLATE.md')) ||
    exists(dir, path.join('.github', 'PULL_REQUEST_TEMPLATE', 'specs-driven.md'));
  const ownPr = theirs(canonical, 'pr-template');
  items.push(ownPr ? item('pr-template', exists(dir, ownPr), ownPr, 'yours (keep-theirs)') : item('pr-template', pr, '.github/PULL_REQUEST_TEMPLATE.md'));

  items.push(item('worktree-new', exists(dir, 'scripts/worktree-new.sh'), 'scripts/worktree-new.sh'));
  items.push(item('worktree-prune', exists(dir, 'scripts/worktree-prune.sh'), 'scripts/worktree-prune.sh'));
  items.push(item('worktree-doc', playbook.includes('.worktrees'), `${WORKSPACE}/PLAYBOOK.md`));

  items.push(item('guard', read(dir, 'scripts/guard.sh').includes('outside plan'), 'scripts/guard.sh'));
  const ownHooks = theirs(canonical, 'hooks');
  const hookText = !ownHooks ? '' : ownHooks.endsWith('/') ? `${read(dir, `${ownHooks}pre-commit`)}\n${read(dir, `${ownHooks}pre-push`)}` : read(dir, ownHooks);
  if (ownHooks === '.githooks/') items.push(item('pre-commit', nativeHooksActive(dir) && nativeHooksWired(dir), ownHooks, 'yours (keep-theirs): wire both pre-commit and pre-push'));
  else if (ownHooks) items.push(item('pre-commit', hookText.includes('scripts/pre-commit.sh'), ownHooks, 'yours (keep-theirs): call scripts/pre-commit.sh and scripts/ci-gates.sh test'));
  else items.push(item('pre-commit', hookLayerOk(dir), 'lefthook.yml'));
  const ownCi = theirs(canonical, 'ci');
  const ciFile = ownCi ? { text: read(dir, ownCi), rel: ownCi } : ciWorkflow(dir);
  const ciMissing = ownCi ? [] : ciMissingPieces(ciFile.text);
  items.push(item('ci', ownCi ? ciFile.text.includes('ci-gates.sh') : ciReady(ciFile.text), ciFile.rel, ownCi ? 'yours (keep-theirs): call scripts/ci-gates.sh' : ciMissing.length ? `missing: ${ciMissing.join(', ')}. Fix: sdk setup --force, or add them to your workflow` : ''));
  items.push(item('gitleaks', read(dir, '.gitleaks.toml').includes('useDefault') && read(dir, 'scripts/guard.sh').includes('gitleaks git'), '.gitleaks.toml'));
  items.push(item('ci-gates', read(dir, 'scripts/ci-gates.sh').includes('eslint-disable'), 'scripts/ci-gates.sh'));
  if (!ownHooks) items.push(item('git-hooks', read(dir, '.githooks/pre-commit').includes('pre-commit.sh'), '.githooks/pre-commit'));
  items.push(item('ruleset', read(dir, `${WORKSPACE}/ruleset.json`).includes('pull_request'), `${WORKSPACE}/ruleset.json`));
  const hookProblems = tools.filter((name) => !hookReady(dir, name));
  items.push(item('hooks', hookProblems.length === 0, hookProblems[0] ? hookFile(hookProblems[0]) : hookFile(tool)));

  items.push(item('notify', exists(dir, 'scripts/notify.sh'), 'scripts/notify.sh'));
  items.push(item('draft-pr', playbook.includes('draft'), `${WORKSPACE}/PLAYBOOK.md`));

  const agent = read(dir, '.github/workflows/agent-ready.yml');
  const agentReadyOk =
    agent.includes('issues:') &&
    agent.includes('collaborators/') &&
    agent.includes('push its own branch') &&
    agent.includes('MAX_RETRIES=2') &&
    !agent.includes('gh pr merge') &&
    !agent.includes('ANTHROPIC_API_KEY') &&
    !agent.includes('<OWNER_GITHUB>') &&
    (tool === 'claude' || tool === 'codex' ? agent.includes('id-token: write') : agent.includes('no OIDC login') && !agent.includes('id-token: write')) &&
    (tool !== 'claude' ||
      (agent.includes('--max-budget-usd 5') &&
        agent.includes('CLAUDE_CODE_OAUTH_TOKEN') &&
        agent.includes('gh issue view') &&
        agent.includes('git status') &&
        agent.includes('scripts/guard.sh') &&
        agent.includes('--permission-mode default') &&
        !agent.includes('Bash(git:*)') && !agent.includes('Bash(git *)')));
  items.push(item('agent-ready', agentReadyOk, '.github/workflows/agent-ready.yml'));
  const ownReview = theirs(canonical, 'agent-review');
  const reviewPath = ownReview || '.github/workflows/agent-review.yml';
  const review = read(dir, reviewPath);
  const reviewCommon =
    review.includes('contents: read') &&
    review.includes(skillPath(tool, 'reviewer')) &&
    review.includes('draft') &&
    !review.includes('**/reviewer');
  const reviewTool =
    tool === 'claude'
      ? review.includes('anthropics/claude-code-action@d305b0f28abc435c6c13fb5a49abec683fbfc74f') &&
        review.includes('CLAUDE_CODE_OAUTH_TOKEN') &&
        !review.includes('claude-code-action@v1')
      : tool === 'codex'
        ? review.includes('openai/codex-action@7c536bb5d85a1862fb9196883f1e73ac7f857114') &&
          review.includes('OPENAI_API_KEY') &&
          review.includes(':read-only')
        : tool === 'cursor'
          ? review.includes('CURSOR_API_KEY') && review.includes('cursor.com/install') && review.includes('cursor-agent')
          : review.includes('KIRO_API_KEY') && review.includes('kiro-cli chat --v3 --no-interactive');
  items.push(item('agent-review', ownReview ? usesClaudeAction(review) && /\bREVIEW\.md\b/.test(review) : reviewCommon && reviewTool && !review.includes('<KIRO_CMD>') && !review.includes('<CURSOR_AGENT_CMD>'), reviewPath, ownReview ? 'yours (keep-theirs): read REVIEW.md in the Claude prompt' : ''));
  const reviewCap = read(dir, REVIEW_FILES[1]);
  if (review.includes(REVIEW_FILES[1]) || readRemoved(dir).includes(REVIEW_FILES[1])) {
    items.push(item('review-cap', reviewCap.length > 0, REVIEW_FILES[1]));
  }
  const featureMap = read(dir, `${WORKSPACE}/feature-map.md`);
  items.push(
    item(
      'feature-map',
      featureMap.includes('Criteria met') && featureMap.includes('Deviations') && featureMap.includes('Evidence'),
      `${WORKSPACE}/feature-map.md`,
    ),
  );
  items.push(item('agent-prompt', read(dir, `${WORKSPACE}/agent-prompt.md`).includes('DATA'), `${WORKSPACE}/agent-prompt.md`));
  const ownOwners = theirs(canonical, 'codeowners');
  const codeowners = read(dir, ownOwners || path.join('.github', 'CODEOWNERS'));
  items.push(item('codeowners', codeowners.includes('specs-driven/config.yaml') && Boolean(ownOwners || codeowners.includes('.github/workflows/') || /^\/\.github\/ /m.test(codeowners)), ownOwners || '.github/CODEOWNERS', ownOwners ? 'yours (keep-theirs)' : ''));
  const ruleset = read(dir, `${WORKSPACE}/ruleset.json`);
  items.push(
    item(
      'ruleset-api',
      ruleset.includes('require_code_owner_review') &&
        ruleset.includes('require_last_push_approval') &&
        ruleset.includes('dismiss_stale_reviews_on_push'),
      `${WORKSPACE}/ruleset.json`,
    ),
  );
  const placeholderFiles = [
    instruction,
    'GOVERNANCE.md',
    path.join(WORKSPACE, 'config.yaml'),
    path.join('.github', 'CODEOWNERS'),
    'scripts/commands.env',
    ...moduleFiles,
  ];
  const unfilled = [];
  for (const rel of placeholderFiles) {
    const text = read(dir, rel)
      .split(/\n/)
      .filter((line) => {
        const key = line.match(/^([A-Z0-9_]+)=/);
        return !(key && OPTIONAL_PLACEHOLDER_KEYS.has(key[1]));
      })
      .join('\n');
    const hits = text.match(/<[A-Z][A-Z0-9_]*>/g) || [];
    if (hits.length) unfilled.push(`${rel}: ${[...new Set(hits)].join(' ')}`);
  }
  items.push(item('placeholders', unfilled.length === 0, unfilled.length ? 'placeholders' : 'filled', unfilled.join('; ')));
  const guard = read(dir, 'scripts/guard.sh');
  items.push(
    item(
      'guard-tests',
      guard.includes('*.test.*') && guard.includes('SPEC_CHANGE') && !guard.includes('*spec*') && guard.includes('printenv') && guard.includes('not approved'),
      'scripts/guard.sh',
    ),
  );
  const stack = detectStack(dir);
  const commandsEnv = read(dir, 'scripts/commands.env');
  const mutationLine = (commandsEnv.match(/^MUTATION_CMD=(.*)$/m) || [])[1] || '';
  const mutationEmpty = mutationLine.trim() === '' || mutationLine.includes('<');
  const suggested = mutationSuggestion(stack) || 'npx stryker run | mutmut run | mvn org.pitest:pitest-maven:mutationCoverage | go-mutesting ./...';
  items.push(item('mutation', true, 'scripts/commands.env', mutationEmpty ? `warn: MUTATION_CMD empty. Suggested: ${suggested}` : ''));
  const boundaryLine = (commandsEnv.match(/^BOUNDARY_CMD=(.*)$/m) || [])[1] || '';
  const boundaryEmpty = boundaryLine.trim() === '' || boundaryLine.includes('<');
  const boundary = boundarySuggestion(stack) || 'dependency-cruiser | lint-imports | deptrac | ArchUnit | go-arch-lint';
  items.push(item('boundary', true, 'scripts/commands.env', boundaryEmpty ? `warn: BOUNDARY_CMD empty. Suggested: ${boundary}` : ''));
  const commandProblems = tools.filter((name) => !read(dir, commandRel(name, 'sdk')).includes('scripts/sdk status'));
  items.push(item('commands', commandProblems.length === 0, commandProblems[0] ? commandRel(commandProblems[0], 'sdk') : commandRel(tool, 'sdk')));
  for (const name of LEGACY_SKILLS) {
    for (const rel of [path.join('skills', name, 'SKILL.md'), skillPath(tool, name)]) {
      if (exists(dir, rel)) items.push(item(`cleanup:${name}`, true, rel, `warn: unused skill ${name}; safe to delete`));
    }
  }
  const drift = featureMapDrift(dir);
  items.push(item('feature-map-drift', drift.length === 0, `${WORKSPACE}/feature-map.md`, drift[0] ? `missing ${drift[0]}` : ''));

  for (const stale of staleHotfixes(dir)) {
    items.push(item('hotfix-followup', true, `${WORKSPACE}/changes/${stale.id}/proposal.md`, `warn: hotfix ${stale.id} is over 1 day old with no follow-up spec. Set "Follow-up: <change-id>" in its proposal.`));
  }
  const levels = levelsOf(config) || ALL_LEVELS;
  const removed = readRemoved(dir);
  const accepted = includeAccepted ? readAccepted(dir) : {};
  const handled = atLevels(items, levels).map((entry) => {
    if ((devcontainerDisabled(removed) && levels.includes(2) && ['devcontainer', 'firewall', 'ssh-agent'].includes(entry.id)) ||
      (entry.id === 'agent-review' && removed.includes(REVIEW_FILES[0])) ||
      (entry.id === 'review-cap' && removed.includes(REVIEW_FILES[1]) && !review.includes(REVIEW_FILES[1]))) {
      return { ...entry, ok: true, skipped: true, detail: '(removed by owner)' };
    }
    const decision = accepted[entry.id];
    if (canAccept(entry) && decision?.path === entry.path && decision?.detail === entry.detail &&
      typeof decision.reason === 'string' && decision.reason.trim() && decision.reason.length <= 500 && !/[\p{Cc}\p{Cf}]/u.test(decision.reason)) {
      return { ...entry, accepted: decision.reason };
    }
    return entry;
  });
  for (const rel of removed) {
    if (!DEVCONTAINER_FILES.includes(rel) && !REVIEW_FILES.includes(rel)) {
      handled.push({ ...item('removed-file', true, rel, '(removed by owner)'), skipped: true });
    }
  }
  const ok = handled.every((entry) => entry.ok || entry.accepted);
  return { ok, tool, levels, items: handled };
}
