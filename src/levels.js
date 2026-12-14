// Levels L1-L8 of "OTTclouds - AI-Driven Development: A Level-Up Playbook" (the Level-Up spec).
// Levels are cumulative: level N keeps every rule of levels 1..N-1, so picking a level adds the
// ones below it. A repo stores its set in specs-driven/config.yaml (`levels: [1, 2, 3, 4, 5]`).
// Setup, prune, `sdk check`, doctor, labels, and the installed scripts (guard.sh, ci-gates.sh,
// notify.sh) test membership in that set. [estimate] numbers live in config `limits:`.

export const ALL_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8];
export const DEFAULT_LEVELS = [1, 2, 3, 4, 5];
// Config schema that uses these numbers. Older configs (0.8.0 and before) are migrated on read.
export const LEVEL_SCHEMA = 'level-up-2';

export const LEVELS = [
  {
    level: 1,
    name: 'Basic Setup',
    capability: 'Agent init: a new dev can use the agent on day one',
    speed: 'first agent-assisted PR of a new dev within 1 day [estimate]',
    quality: 'convention review comments < 1 per PR [estimate]',
    adds: 'trimmed AGENTS.md (CLAUDE.md imports it), ~3 scoped rules, ~3 skills, /sdk commands, owner + CODEOWNERS, PR template. Always on',
  },
  {
    level: 2,
    name: 'Advanced Setup',
    capability: 'Sandbox env + MCP + context management',
    speed: 'first green build in the sandbox < 1 hour [estimate]',
    quality: 'repeated agent mistakes already covered by a rule = 0',
    adds: 'devcontainer on the CI image (no prod secrets, forwarded SSH agent), Claude sandbox + secret deny rules, least-privilege MCP config, secret-read guard, prune report',
  },
  {
    level: 3,
    name: 'Plan-First',
    capability: 'Read-only plan, approved by a person before code',
    speed: 'PRs needing a second design round < 10% [estimate]',
    quality: 'multi-file PRs with an approved plan attached = 100%',
    adds: 'plan (files, interfaces, verify; one screen), draft PR, guard: no source edit before an owner adds plan-approved, edits stay inside the plan, ask mode read-only; CI rejects a multi-file PR without an approved plan',
  },
  {
    level: 4,
    name: 'Isolation',
    capability: 'One worktree per task, no shared mutable state',
    speed: 'workspace setup for a new task < 2 minutes [estimate]',
    quality: 'incidents from state shared between tasks = 0',
    adds: 'worktree-new.sh (port, DB schema, Redis prefix, storage, browser profile, .env, shared cache), worktree-prune.sh, sdk draft opens the task worktree, at most 3 task worktrees per clone [estimate]',
  },
  {
    level: 5,
    name: 'Enforcement',
    capability: '4 layers of checks outside the agent, no silent bypass',
    speed: 'mechanical (format/lint) comments in human review = 0 per PR',
    quality: 'lint/type/secret findings reaching CI = 0; unapproved suppression or config change merged = 0',
    adds: 'agent hooks (destructive commands, secret reads, non-local migrations, hook bypass), Lefthook pre-commit (< 30s [estimate]) + pre-push, CI gates (gitleaks, semgrep, OSV-Scanner, optional GitHub Dependency Review, new suppressions, lint-config-approved), ruleset + CODEOWNERS, read-only reviewer agent with a run cap, hotfix lane',
  },
  {
    level: 6,
    name: 'Spec-Driven + TDD',
    capability: 'Spec + tests define "done"',
    speed: 'QA round trips per feature <= 1 [estimate]',
    quality: 'criteria covered by tests = 100%, mutation score > 70% [estimate]',
    adds: 'EARS requirements with ids and out-of-scope, <= 7 criteria per spec [estimate], tests first citing AC ids, tests-approved freeze, CI rejects implementation commits that edit tests, mutation gate',
  },
  {
    level: 7,
    name: 'Parallel',
    capability: 'One dev runs several sessions in parallel, one reviewer',
    speed: 'lead time spec approve -> merge 30% lower than L6 [estimate]',
    quality: 'change failure rate not above L6; plan deviations the hook missed = 0',
    adds: 'parallel-batch skill (approved specs only, separate modules), hook stops edits to migrations, notify/stop hook pings Slack, draft PR as status board',
  },
  {
    level: 8,
    name: 'Autonomous Agentic',
    capability: 'Agent runs unattended in CI',
    speed: 'agent-ready issues reaching a PR unattended > 50% [estimate]',
    quality: 'agent PRs merged without manual rework > 70% [estimate]',
    adds: 'agent-ready.yml (label by a writer, OIDC, turn/retry/budget limits, open agent PR cap, agent never merges), feature map + drift check, boundary check, feature flags',
  },
].map((entry) => ({ ...entry, needs: ALL_LEVELS.filter((level) => level < entry.level) }));

// Kit files that belong to levels (installed when ANY of them is on). Everything else is L1.
const FILE_LEVELS = {
  '.devcontainer/devcontainer.json': [2],
  '.devcontainer/init-firewall.sh': [2],
  '.devcontainer/firewall-allow.txt': [2],
  '.mcp.json': [2],
  '.cursor/mcp.json': [2],
  '.kiro/settings/mcp.json': [2],
  // Agent hooks run guard.sh: secret reads (L2), plan (L3), enforcement (L5), tests (L6).
  '.claude/settings.json': [2],
  '.cursor/hooks.json': [2],
  '.codex/hooks.json': [2],
  '.kiro/hooks/guard.json': [2],
  'scripts/guard.sh': [2],
  'scripts/notify.sh': [2],
  '.claude/agents/reviewer.md': [5],
  'scripts/ci-gates.sh': [3],
  'scripts/worktree-new.sh': [4],
  'scripts/worktree-prune.sh': [4],
  '.gitleaks.toml': [5],
  'scripts/pre-commit.sh': [5],
  '.githooks/pre-commit': [5],
  '.githooks/pre-push': [5],
  'lefthook.yml': [5],
  'scripts/lefthook-sdk.yml': [5],
  '.github/workflows/ci.yml': [5],
  '.github/workflows/specs-driven-ci.yml': [5],
  '.github/actions/gitleaks/action.yml': [5],
  'specs-driven/ruleset.json': [5],
  '.github/workflows/agent-review.yml': [5],
  'scripts/review-cap.sh': [5],
  '.github/workflows/agent-ready.yml': [8],
  'specs-driven/agent-prompt.md': [8],
};

export const SKILL_LEVELS = { 'parallel-batch': [7] };

export function isLevel(value) {
  return Number.isInteger(value) && value >= 1 && value <= 8;
}

export function levelName(level) {
  return LEVELS.find((entry) => entry.level === level)?.name || '';
}

// "1,2,5", "L1,L2", "[1, 2]" -> sorted unique levels, or null when any part is not a level.
export function parseLevels(value) {
  const parts = String(value ?? '').replace(/[[\]]/g, '').split(',').map((part) => part.trim().replace(/^l/i, '')).filter(Boolean);
  if (!parts.length || !parts.every((part) => /^[0-9]+$/.test(part) && isLevel(Number(part)))) return null;
  return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}

// Levels are cumulative: add every level below the highest one picked. notes: one short line.
export function closeLevels(levels) {
  const top = Math.max(1, ...levels.filter(isLevel));
  const all = ALL_LEVELS.filter((level) => level <= top);
  const added = all.filter((level) => !levels.includes(level));
  const notes = added.length ? [`${added.map((level) => `L${level}`).join(', ')} added: levels are cumulative (L${top} keeps every rule of L1-L${top - 1})`] : [];
  return { levels: all, notes };
}

// Drop levels and every level above the lowest one dropped. Returns what else went with them.
export function dropLevels(levels, drop) {
  const low = Math.min(...drop);
  const next = levels.filter((level) => level < low);
  const extra = levels.filter((level) => level >= low && !drop.includes(level));
  return { levels: next, extra };
}

// 0.8.0 numbering -> Level-Up spec numbering. Old L1 Spec -> L1 + L3 Plan-First, L2 Sandbox (git hooks)
// -> L5, L3 Guard -> L2 + L3 + L5, L4 Worktrees -> L4, L5 TDD and L6 Mutation -> L6, L7 Notify -> L7,
// L8 Agent CI -> L8. The result is closed (cumulative), so nothing that was on turns off.
const OLD_TO_NEW = { 1: [1, 3], 2: [5], 3: [2, 3, 5], 4: [4], 5: [6], 6: [6], 7: [7], 8: [8] };

export function migrateLevels(old) {
  return closeLevels(old.flatMap((level) => OLD_TO_NEW[level] || [])).levels;
}

// The levels in force: the saved list, all eight for an install that predates levels, null for no install.
export function levelsOf(config) {
  if (!config) return null;
  return Array.isArray(config.levels) && config.levels.length && config.levels.every(isLevel) ? config.levels : ALL_LEVELS;
}

function allows(rule, levels) {
  return !rule || rule.some((level) => levels.includes(level));
}

export function fileActive(rel, levels) {
  return allows(FILE_LEVELS[String(rel).split('\\').join('/')], levels);
}

export function skillActive(name, levels) {
  return allows(SKILL_LEVELS[name], levels);
}

export function formatLevels(current) {
  const lines = [current ? `levels on: ${current.map((level) => `L${level}`).join(' ')}` : 'no install yet (setup default: L1-L5)'];
  for (const entry of LEVELS) {
    const mark = current ? (current.includes(entry.level) ? '[on] ' : '[off]') : '     ';
    lines.push(`${mark} L${entry.level} ${entry.name}: ${entry.capability}`);
    lines.push(`       kit: ${entry.adds}`);
    lines.push(`       gate: speed ${entry.speed}; quality ${entry.quality}`);
  }
  lines.push('Levels are cumulative. Change: bash scripts/sdk level add 6 | remove 7 | set 1,2,3. Removing a level deletes its unedited files; edited ones are kept.');
  lines.push('[estimate] limits: specs-driven/config.yaml `limits:`.');
  return lines.join('\n');
}
