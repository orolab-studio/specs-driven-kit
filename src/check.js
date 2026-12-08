import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from './config.js';
import { DEFAULT_MODULES, MARKER, WORKSPACE } from './constants.js';
import { instructionRel, mcpRel, ruleRel, skillRoot } from './layout.js';

const OPTIONAL_PLACEHOLDER_KEYS = new Set(['MUTATION_CMD', 'MUTATION_SCORE_REGEX']);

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

export function evaluate(dir) {
  const config = readConfig(dir);
  const items = [];
  if (!config) {
    items.push(item('config', false, `${WORKSPACE}/config.yaml`, 'not initialized'));
    return { ok: false, tool: null, items };
  }
  const tool = config.tool;
  const instruction = instructionRel(tool);
  const instructionText = read(dir, instruction);
  const playbook = read(dir, path.join(WORKSPACE, 'PLAYBOOK.md'));
  items.push(item('instruction', instructionText.includes(MARKER), instruction));

  const areas = config.areas?.length ? config.areas : [];
  if (areas.length === 0) items.push(item('rules', false, '', 'config has no areas'));
  for (const area of areas) {
    const rel = ruleRel(tool, area, { ...DEFAULT_MODULES, ...(config.modules || {}) });
    const text = read(dir, rel);
    items.push(item(`rule:${area}`, text.includes(MARKER) && text.includes('Error this prevents'), rel));
  }

  for (const name of ['spec-change', 'test-writer', 'implementer', 'reviewer']) {
    const rel = path.join(skillRoot(tool), name, 'SKILL.md');
    items.push(item(`skill:${name}`, read(dir, rel).includes(`name: ${name}`), rel));
  }
  items.push(item('playbook', playbook.includes('Approved-by') && playbook.includes('Tier'), `${WORKSPACE}/PLAYBOOK.md`));
  const governance = read(dir, 'GOVERNANCE.md');
  items.push(item('governance', governance.includes('Exactly one agent') && governance.includes('DATA') && governance.includes('personal'), 'GOVERNANCE.md'));
  items.push(item('workspace', exists(dir, path.join(WORKSPACE, 'changes')), `${WORKSPACE}/changes`));

  const managedInstructions = [
    ['claude', 'CLAUDE.md'],
    ['agents', 'AGENTS.md'],
    ['kiro', path.join('.kiro', 'steering', 'product.md')],
  ].filter(([, rel]) => read(dir, rel).includes(MARKER));
  const expected = tool === 'kiro' ? 'kiro' : tool === 'claude' ? 'claude' : 'agents';
  const extra = managedInstructions.filter(([name]) => name !== expected);
  items.push(item('one-agent', managedInstructions.length === 1 && extra.length === 0, managedInstructions.map(([, rel]) => rel).join(', ')));

  const devcontainer = read(dir, path.join('.devcontainer', 'devcontainer.json'));
  const firewall = read(dir, path.join('.devcontainer', 'init-firewall.sh'));
  items.push(
    item(
      'devcontainer',
      devcontainer.includes('"image"') &&
        devcontainer.includes('workspaceFolder') &&
        !devcontainer.includes('SSH_AUTH_SOCK') &&
        firewall.includes('SDK_FIREWALL') &&
        firewall.includes('iptables'),
      '.devcontainer/devcontainer.json',
    ),
  );
  const mcp = mcpRel(tool);
  if (mcp) items.push(item('mcp', exists(dir, mcp) && read(dir, mcp).includes('mcpServers'), mcp));
  else items.push(item('mcp', playbook.includes('codex mcp'), `${WORKSPACE}/PLAYBOOK.md`));
  const secretBlob = [devcontainer, mcp ? read(dir, mcp) : '', read(dir, path.join('.github', 'workflows', 'agent-ready.yml'))].join('\n');
  items.push(item('secrets', !SECRET.test(secretBlob), '', SECRET.test(secretBlob) ? 'secret pattern found' : ''));

  const pr =
    exists(dir, path.join('.github', 'PULL_REQUEST_TEMPLATE.md')) ||
    exists(dir, path.join('.github', 'PULL_REQUEST_TEMPLATE', 'specs-driven.md'));
  items.push(item('pr-template', pr, '.github/PULL_REQUEST_TEMPLATE.md'));

  items.push(item('worktree-new', exists(dir, 'scripts/worktree-new.sh'), 'scripts/worktree-new.sh'));
  items.push(item('worktree-prune', exists(dir, 'scripts/worktree-prune.sh'), 'scripts/worktree-prune.sh'));
  items.push(item('worktree-doc', playbook.includes('.worktrees'), `${WORKSPACE}/PLAYBOOK.md`));

  items.push(item('guard', read(dir, 'scripts/guard.sh').includes('outside plan'), 'scripts/guard.sh'));
  items.push(item('pre-commit', exists(dir, 'lefthook.yml') && exists(dir, 'scripts/pre-commit.sh'), 'lefthook.yml'));
  const ci = read(dir, '.github/workflows/ci.yml');
  items.push(
    item(
      'ci',
      ci.includes('ci-gates.sh') &&
        ci.includes('gitleaks/gitleaks-action') &&
        ci.includes('semgrep/semgrep-action@713efdd345f3035192eaa63f56867b88e63e4e5d') &&
        ci.includes('actions/dependency-review-action@bbc44d14a204704ccc493733616cd1e93a0321ec') &&
        ci.includes('permissions:'),
      '.github/workflows/ci.yml',
    ),
  );
  items.push(item('gitleaks', read(dir, '.gitleaks.toml').includes('useDefault') && read(dir, 'scripts/guard.sh').includes('gitleaks git'), '.gitleaks.toml'));
  items.push(item('ci-gates', read(dir, 'scripts/ci-gates.sh').includes('eslint-disable'), 'scripts/ci-gates.sh'));
  items.push(item('git-hooks', read(dir, '.githooks/pre-commit').includes('pre-commit.sh'), '.githooks/pre-commit'));
  items.push(item('ruleset', read(dir, `${WORKSPACE}/ruleset.json`).includes('pull_request'), `${WORKSPACE}/ruleset.json`));
  if (tool === 'claude') {
    const settings = read(dir, '.claude/settings.json');
    items.push(item('hooks', settings.includes('scripts/guard.sh') && settings.includes('Read(./.env'), '.claude/settings.json'));
  } else if (tool === 'kiro') {
    items.push(item('hooks', read(dir, '.kiro/hooks/guard.json').includes('scripts/guard.sh'), '.kiro/hooks/guard.json'));
  } else if (tool === 'codex') {
    items.push(item('hooks', read(dir, '.codex/hooks.json').includes('scripts/guard.sh codex'), '.codex/hooks.json'));
  } else {
    items.push(item('hooks', read(dir, '.cursor/hooks.json').includes('scripts/guard.sh cursor'), '.cursor/hooks.json'));
  }

  items.push(item('notify', exists(dir, 'scripts/notify.sh'), 'scripts/notify.sh'));
  items.push(item('draft-pr', playbook.includes('draft'), `${WORKSPACE}/PLAYBOOK.md`));

  const agent = read(dir, '.github/workflows/agent-ready.yml');
  const agentReadyOk =
    agent.includes('issues:') &&
    agent.includes('collaborators/') &&
    agent.includes('push its own branch') &&
    agent.includes('MAX_RETRIES=2') &&
    agent.includes('id-token: write') &&
    !agent.includes('gh pr merge') &&
    !agent.includes('ANTHROPIC_API_KEY') &&
    !agent.includes('<OWNER_GITHUB>') &&
    (tool !== 'claude' || (agent.includes('--max-budget-usd 5') && agent.includes('CLAUDE_CODE_OAUTH_TOKEN') && agent.includes('gh issue view')));
  items.push(item('agent-ready', agentReadyOk, '.github/workflows/agent-ready.yml'));
  const review = read(dir, '.github/workflows/agent-review.yml');
  items.push(
    item(
      'agent-review',
      review.includes('anthropics/claude-code-action@d305b0f28abc435c6c13fb5a49abec683fbfc74f') &&
        review.includes('CLAUDE_CODE_OAUTH_TOKEN') &&
        review.includes('contents: read') &&
        review.includes('reviewer/SKILL.md') &&
        review.includes('draft') &&
        !review.includes('claude-code-action@v1') &&
        !review.includes('**/reviewer'),
      '.github/workflows/agent-review.yml',
    ),
  );
  const featureMap = read(dir, `${WORKSPACE}/feature-map.md`);
  items.push(
    item(
      'feature-map',
      featureMap.includes('Criteria met') && featureMap.includes('Deviations') && featureMap.includes('Evidence'),
      `${WORKSPACE}/feature-map.md`,
    ),
  );
  items.push(item('agent-prompt', read(dir, `${WORKSPACE}/agent-prompt.md`).includes('DATA'), `${WORKSPACE}/agent-prompt.md`));
  const codeowners = read(dir, path.join('.github', 'CODEOWNERS'));
  items.push(item('codeowners', codeowners.includes('specs-driven/config.yaml') && codeowners.includes('.github/workflows/'), '.github/CODEOWNERS'));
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
    path.join('.devcontainer', 'devcontainer.json'),
    'scripts/commands.env',
  ];
  if (mcp) placeholderFiles.push(mcp);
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
  items.push(item('placeholders', unfilled.length === 0, unfilled[0] || 'filled', unfilled.join('; ')));
  const guard = read(dir, 'scripts/guard.sh');
  items.push(
    item(
      'guard-tests',
      guard.includes('*.test.*') && guard.includes('SPEC_CHANGE') && !guard.includes('*spec*') && guard.includes('printenv'),
      'scripts/guard.sh',
    ),
  );

  const ok = items.every((entry) => entry.ok);
  return { ok, tool, items };
}
