import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from './config.js';
import { DEFAULT_MODULES, MARKER, WORKSPACE } from './constants.js';
import { instructionRel, mcpRel, ruleRel, skillRoot } from './layout.js';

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

  for (const name of ['spec-change', 'write-tests', 'test-writer', 'implementer', 'reviewer']) {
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
  items.push(item('devcontainer', devcontainer.includes('<CI_IMAGE>') && devcontainer.includes('workspaceFolder'), '.devcontainer/devcontainer.json'));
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
  items.push(item('ci', read(dir, '.github/workflows/ci.yml').includes('ci-gates.sh') && read(dir, '.github/workflows/ci.yml').includes('gitleaks/gitleaks-action'), '.github/workflows/ci.yml'));
  items.push(item('gitleaks', read(dir, '.gitleaks.toml').includes('useDefault') && read(dir, 'scripts/guard.sh').includes('gitleaks git'), '.gitleaks.toml'));
  items.push(item('ci-gates', read(dir, 'scripts/ci-gates.sh').includes('eslint-disable'), 'scripts/ci-gates.sh'));
  items.push(item('git-hooks', read(dir, '.githooks/pre-commit').includes('pre-commit.sh'), '.githooks/pre-commit'));
  items.push(item('ruleset', read(dir, `${WORKSPACE}/ruleset.json`).includes('pull_request'), `${WORKSPACE}/ruleset.json`));
  if (tool === 'claude') {
    items.push(item('hooks', read(dir, '.claude/settings.json').includes('scripts/guard.sh'), '.claude/settings.json'));
  } else if (tool === 'kiro') {
    items.push(item('hooks', read(dir, '.kiro/hooks/guard.json').includes('scripts/guard.sh'), '.kiro/hooks/guard.json'));
  } else {
    items.push(item('hooks', playbook.includes('does not ship a hook file'), `${WORKSPACE}/PLAYBOOK.md`));
  }

  items.push(item('notify', exists(dir, 'scripts/notify.sh'), 'scripts/notify.sh'));
  items.push(item('draft-pr', playbook.includes('draft'), `${WORKSPACE}/PLAYBOOK.md`));

  const agent = read(dir, '.github/workflows/agent-ready.yml');
  const agentReadyOk =
    agent.includes('agent-ready') &&
    agent.includes('id-token: write') &&
    !agent.includes('gh pr merge') &&
    !agent.includes('ANTHROPIC_API_KEY') &&
    (tool !== 'claude' || agent.includes('CLAUDE_CODE_OAUTH_TOKEN'));
  items.push(item('agent-ready', agentReadyOk, '.github/workflows/agent-ready.yml'));
  const review = read(dir, '.github/workflows/agent-review.yml');
  items.push(
    item(
      'agent-review',
      review.includes('anthropics/claude-code-action@v1') &&
        review.includes('CLAUDE_CODE_OAUTH_TOKEN') &&
        review.includes('contents: read') &&
        review.includes('reviewer/SKILL.md') &&
        review.includes('draft'),
      '.github/workflows/agent-review.yml',
    ),
  );
  items.push(item('feature-map', exists(dir, `${WORKSPACE}/feature-map.md`), `${WORKSPACE}/feature-map.md`));
  items.push(item('agent-prompt', read(dir, `${WORKSPACE}/agent-prompt.md`).includes('DATA'), `${WORKSPACE}/agent-prompt.md`));

  const ok = items.every((entry) => entry.ok);
  return { ok, tool, items };
}
