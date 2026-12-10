// Adoption levels L1-L8 of the AI-Driven Development Level-Up playbook. A repo picks a SET of
// levels (`levels: [1, 2, 3]` in specs-driven/config.yaml). Setup, prune, `sdk check`, doctor,
// labels, and the installed scripts (guard.sh, ci-gates.sh, notify.sh) test membership in that
// set. A config without `levels:` predates levels and keeps all eight.
// A level lists the levels it needs; those are added with it (`needs`).

export const ALL_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8];
export const DEFAULT_LEVELS = [1, 2, 3, 4, 5];

export const LEVELS = [
  { level: 1, name: 'Spec', needs: [], adds: 'specs-driven/, AGENTS.md block, rules, skills, /sdk commands, chat-first fix, PR template, CODEOWNERS; sdk check validates the plan (EARS, risk, flag). Always on' },
  { level: 2, name: 'Sandbox', needs: [], adds: 'git hooks: pre-commit secret scan (gitleaks) + format/lint, pre-push tests; sdk check --prune' },
  { level: 3, name: 'Guard', needs: [], adds: 'agent hooks run guard.sh: no source edits before plan-approved, ask mode read-only, secret reads, destructive commands; ci.yml gates + gitleaks action; ruleset' },
  { level: 4, name: 'Worktrees', needs: [], adds: 'worktree-new.sh, worktree-prune.sh, parallel-batch skill' },
  { level: 5, name: 'Tests (TDD)', needs: [3], adds: 'test-first phase, tests-approved freeze, AC ids required in test names' },
  { level: 6, name: 'Mutation and boundaries', needs: [3], adds: 'MUTATION_CMD, BOUNDARY_CMD, lint-config-approved gate' },
  { level: 7, name: 'Notify', needs: [3], adds: 'notify.sh posts guard blocks and agent stops to Slack' },
  { level: 8, name: 'Agent CI', needs: [3], adds: 'agent-review.yml, agent-ready.yml, review cap, feature-map drift in CI' },
];

// Kit files that belong to levels (installed when ANY of them is on). Everything else is L1.
// guard.sh and ci-gates.sh are shared: git hooks (L2) and the agent hooks and CI (L3) both call them.
const FILE_LEVELS = {
  'scripts/guard.sh': [2, 3],
  'scripts/ci-gates.sh': [2, 3],
  '.gitleaks.toml': [2, 3],
  'scripts/pre-commit.sh': [2],
  '.githooks/pre-commit': [2],
  '.githooks/pre-push': [2],
  'lefthook.yml': [2],
  '.claude/settings.json': [3],
  '.cursor/hooks.json': [3],
  '.codex/hooks.json': [3],
  '.kiro/hooks/guard.json': [3],
  'scripts/notify.sh': [3],
  '.github/workflows/ci.yml': [3],
  '.github/workflows/specs-driven-ci.yml': [3],
  '.github/actions/gitleaks/action.yml': [3],
  'specs-driven/ruleset.json': [3],
  'scripts/worktree-new.sh': [4],
  'scripts/worktree-prune.sh': [4],
  '.github/workflows/agent-review.yml': [8],
  '.github/workflows/agent-ready.yml': [8],
  'scripts/review-cap.sh': [8],
  'specs-driven/agent-prompt.md': [8],
};

export const SKILL_LEVELS = { 'parallel-batch': [4] };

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

// Add L1 and what the picked levels need. notes: one short line per addition.
export function closeLevels(levels) {
  const set = new Set(levels);
  const notes = [];
  if (!set.has(1)) {
    set.add(1);
    notes.push('L1 is required: added');
  }
  for (const entry of LEVELS) {
    if (!set.has(entry.level)) continue;
    for (const need of entry.needs) {
      if (set.has(need)) continue;
      set.add(need);
      const by = LEVELS.filter((other) => set.has(other.level) && other.needs.includes(need)).map((other) => `L${other.level}`);
      notes.push(`L${need} ${levelName(need)} added: ${by.join(', ')} need${by.length === 1 ? 's' : ''} it`);
    }
  }
  return { levels: [...set].sort((a, b) => a - b), notes };
}

// Drop levels, and the levels that need them. Returns what else went with them.
export function dropLevels(levels, drop) {
  const set = new Set(levels);
  const gone = new Set(drop);
  for (let more = true; more;) {
    more = false;
    for (const entry of LEVELS) {
      if (gone.has(entry.level) || !entry.needs.some((need) => gone.has(need))) continue;
      gone.add(entry.level);
      more = true;
    }
  }
  for (const level of gone) set.delete(level);
  const extra = [...gone].filter((level) => !drop.includes(level) && levels.includes(level)).sort((a, b) => a - b);
  return { levels: [...set].sort((a, b) => a - b), extra };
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
    const needs = entry.needs.length ? ` (needs ${entry.needs.map((level) => `L${level}`).join(', ')})` : '';
    lines.push(`${mark} L${entry.level} ${entry.name}${needs}: ${entry.adds}`);
  }
  lines.push('Change: bash scripts/sdk level add 6,8 | remove 4 | set 1,2,3. Removing a level deletes its unedited files; edited ones are kept.');
  return lines.join('\n');
}
