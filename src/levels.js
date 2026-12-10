// Adoption levels L1-L8 of the AI-Driven Development Level-Up playbook. Cumulative:
// level N installs and enforces everything of levels 1..N. setup, prune, `sdk check`,
// doctor, labels, and the installed scripts (guard.sh, ci-gates.sh, notify.sh) read
// `level:` in specs-driven/config.yaml. A config without `level:` predates levels
// and keeps everything (L8).

export const MAX_LEVEL = 8;
export const LEGACY_LEVEL = MAX_LEVEL;
// L3 is the first level where the plan is enforced (guard + CI), without the
// test-first ceremony (L5) or agent CI that needs tool secrets (L8).
export const DEFAULT_LEVEL = 3;

export const LEVELS = [
  { level: 1, name: 'Spec', adds: 'specs-driven/, AGENTS.md block, rules, skills, /sdk commands, chat-first fix, PR template, CODEOWNERS; sdk check validates the plan (EARS, risk, flag)' },
  { level: 2, name: 'Sandbox', adds: 'git hooks: pre-commit secret scan (gitleaks) + format/lint, pre-push tests; sdk check --prune' },
  { level: 3, name: 'Guard', adds: 'agent hooks run guard.sh: no source edits before plan-approved, ask mode read-only, secret reads, destructive commands; ci.yml gates + gitleaks action; ruleset' },
  { level: 4, name: 'Worktrees', adds: 'worktree-new.sh, worktree-prune.sh, parallel-batch skill' },
  { level: 5, name: 'Tests (TDD)', adds: 'test-first phase, tests-approved freeze, AC ids required in test names' },
  { level: 6, name: 'Mutation and boundaries', adds: 'MUTATION_CMD, BOUNDARY_CMD, lint-config-approved gate' },
  { level: 7, name: 'Notify', adds: 'notify.sh posts guard blocks and agent stops to Slack' },
  { level: 8, name: 'Agent CI', adds: 'agent-review.yml, agent-ready.yml, review cap, feature-map drift in CI' },
];

// Kit files that belong to a level above 1. Everything else (and optional module files) is L1.
const FILE_LEVELS = {
  'scripts/guard.sh': 2,
  'scripts/pre-commit.sh': 2,
  'scripts/ci-gates.sh': 2,
  '.githooks/pre-commit': 2,
  '.githooks/pre-push': 2,
  'lefthook.yml': 2,
  '.gitleaks.toml': 2,
  '.claude/settings.json': 3,
  '.cursor/hooks.json': 3,
  '.codex/hooks.json': 3,
  '.kiro/hooks/guard.json': 3,
  'scripts/notify.sh': 3,
  '.github/workflows/ci.yml': 3,
  '.github/workflows/specs-driven-ci.yml': 3,
  '.github/actions/gitleaks/action.yml': 3,
  'specs-driven/ruleset.json': 3,
  'scripts/worktree-new.sh': 4,
  'scripts/worktree-prune.sh': 4,
  '.github/workflows/agent-review.yml': 8,
  '.github/workflows/agent-ready.yml': 8,
  'scripts/review-cap.sh': 8,
  'specs-driven/agent-prompt.md': 8,
};

export const SKILL_LEVELS = { 'parallel-batch': 4 };

export function fileLevel(rel) {
  return FILE_LEVELS[String(rel).split('\\').join('/')] || 1;
}

export function skillLevel(name) {
  return SKILL_LEVELS[name] || 1;
}

export function isLevel(value) {
  return Number.isInteger(value) && value >= 1 && value <= MAX_LEVEL;
}

// Accepts 3, "3", "L3", "l3". Returns null when it is not a level.
export function parseLevel(value) {
  const text = String(value ?? '').trim().replace(/^l/i, '');
  if (!/^[0-9]+$/.test(text)) return null;
  const level = Number(text);
  return isLevel(level) ? level : null;
}

// The level in force: the saved level, L8 for an install that predates levels, null for no install.
export function levelOf(config) {
  if (!config) return null;
  return isLevel(config.level) ? config.level : LEGACY_LEVEL;
}

export function levelName(level) {
  return LEVELS.find((entry) => entry.level === level)?.name || '';
}

export function formatLevels(current) {
  const lines = current ? [`level ${current} (${levelName(current)})`] : ['no install yet (setup default: L3)'];
  for (const entry of LEVELS) {
    const mark = current && entry.level <= current ? '✔' : ' ';
    const here = entry.level === current ? ' ← current' : '';
    lines.push(`${mark} L${entry.level} ${entry.name}: ${entry.adds}${here}`);
  }
  lines.push('Change: bash scripts/sdk level <1-8>. Lowering removes unedited files of higher levels; edited ones are kept.');
  return lines.join('\n');
}
