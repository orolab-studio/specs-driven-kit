import fs from 'node:fs';
import path from 'node:path';
import { readConfig, selectedTools } from './config.js';
import { CORE_SKILLS, DEFAULT_MODULES, LEGACY_SKILLS, MARKER, WORKSPACE } from './constants.js';
import { featureMapDrift } from './feature-map.js';
import { mcpRel, ruleRel, skillRoot } from './layout.js';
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

function hookFile(name) {
  if (name === 'claude') return '.claude/settings.json';
  if (name === 'kiro') return path.join('.kiro', 'hooks', 'guard.json');
  if (name === 'codex') return path.join('.codex', 'hooks.json');
  return path.join('.cursor', 'hooks.json');
}

function lefthookWired(text) {
  return text.includes('scripts/pre-commit.sh') && /pre-push:[\s\S]*ci-gates\.sh\s+test/.test(text);
}

function hookLayerOk(dir) {
  const lefthook = read(dir, 'lefthook.yml');
  if (lefthook.trim()) return lefthookWired(lefthook);
  const pre = read(dir, path.join('.githooks', 'pre-commit'));
  const push = read(dir, path.join('.githooks', 'pre-push'));
  return pre.includes('scripts/pre-commit.sh') && push.includes('ci-gates.sh') && /\btest\b/.test(push);
}

function ciReady(text) {
  return (
    text.includes('ci-gates.sh') &&
    text.includes('gitleaks/gitleaks-action') &&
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

function hookReady(dir, name) {
  const text = read(dir, hookFile(name));
  if (name === 'claude') return text.includes('scripts/guard.sh') && text.includes('Read(./.env');
  if (name === 'kiro') return text.includes('scripts/guard.sh');
  if (name === 'codex') return text.includes('scripts/guard.sh codex');
  return text.includes('scripts/guard.sh cursor');
}

function skillLinksMatch(dir, tools) {
  const sourceRoot = path.join(dir, 'skills');
  if (!fs.existsSync(sourceRoot)) return false;
  const names = fs.readdirSync(sourceRoot).filter((name) => fs.existsSync(path.join(sourceRoot, name, 'SKILL.md')));
  if (names.length === 0) return false;
  for (const tool of tools) {
    const link = path.join(dir, skillRoot(tool));
    let stat;
    try {
      stat = fs.lstatSync(link);
    } catch {
      return false;
    }
    if (stat.isSymbolicLink()) {
      const expected = path.relative(path.dirname(link), path.join(dir, 'skills'));
      if (fs.readlinkSync(link) !== expected) return false;
      continue;
    }
    if (!stat.isDirectory()) return false;
    for (const name of names) {
      const toolSkill = path.join(link, name);
      let skillStat;
      try {
        skillStat = fs.lstatSync(toolSkill);
      } catch {
        return false;
      }
      if (!skillStat.isSymbolicLink()) continue;
      const expected = path.relative(link, path.join(sourceRoot, name));
      if (fs.readlinkSync(toolSkill) !== expected) return false;
    }
  }
  return true;
}

export function evaluate(dir) {
  const config = readConfig(dir);
  const items = [];
  if (!config) {
    items.push(item('config', false, `${WORKSPACE}/config.yaml`, 'not initialized'));
    return { ok: false, tool: null, items };
  }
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
      const rel = ruleRel(name, area, { ...DEFAULT_MODULES, ...(config.modules || {}) });
      const text = read(dir, rel);
      items.push(item(`rule:${name}:${area}`, text.includes(MARKER) && text.includes('Error this prevents'), rel));
    }
  }

  for (const name of CORE_SKILLS) {
    const rel = path.join('skills', name, 'SKILL.md');
    items.push(item(`skill:${name}`, read(dir, rel).includes(`name: ${name}`), rel));
  }
  items.push(item('skill-links', skillLinksMatch(dir, tools), 'skills'));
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
  let primaryOk = instructionText.includes(MARKER);
  if (tools.includes('claude')) primaryOk = primaryOk && claude.includes('@AGENTS.md') && !claude.includes('## Commands');
  if (claude.includes('## Commands')) primaryOk = false;
  if (tools.includes('kiro')) primaryOk = primaryOk && kiro.includes('AGENTS.md') && !kiro.includes('## Commands');
  items.push(item('one-agent', primaryOk, 'AGENTS.md'));

  const devcontainer = read(dir, path.join('.devcontainer', 'devcontainer.json'));
  const firewall = read(dir, path.join('.devcontainer', 'init-firewall.sh'));
  items.push(
    item(
      'devcontainer',
      devcontainer.includes('"image"') &&
        devcontainer.includes('workspaceFolder') &&
        firewall.includes('SDK_FIREWALL') &&
        firewall.includes('iptables') &&
        (!devcontainer.includes('SSH_AUTH_SOCK') || config.sshAgent === 'opt-in' || devcontainer.includes('ssh-agent: opt-in')),
      '.devcontainer/devcontainer.json',
    ),
  );
  const firewallOn = /"SDK_FIREWALL"\s*:\s*"1"/.test(devcontainer);
  items.push(item('firewall', true, '.devcontainer/devcontainer.json', firewallOn ? 'SDK_FIREWALL=1' : 'warn: firewall off (set SDK_FIREWALL=1)'));
  const sshOn = devcontainer.includes('SSH_AUTH_SOCK');
  items.push(item('ssh-agent', !sshOn || config.sshAgent === 'opt-in' || devcontainer.includes('ssh-agent: opt-in'), '.devcontainer/devcontainer.json', sshOn ? 'opt-in' : 'off'));
  const mcpFiles = tools.map((name) => mcpRel(name)).filter(Boolean);
  const mcpOk = tools.every((name) => {
    const rel = mcpRel(name);
    if (!rel) return playbook.includes('codex mcp');
    return exists(dir, rel) && read(dir, rel).includes('mcpServers');
  });
  items.push(item('mcp', mcpOk, mcpFiles[0] || `${WORKSPACE}/PLAYBOOK.md`));
  const secretBlob = [devcontainer, ...mcpFiles.map((rel) => read(dir, rel)), read(dir, path.join('.github', 'workflows', 'agent-ready.yml'))].join('\n');
  items.push(item('secrets', !SECRET.test(secretBlob), '', SECRET.test(secretBlob) ? 'secret pattern found' : ''));

  const pr =
    exists(dir, path.join('.github', 'PULL_REQUEST_TEMPLATE.md')) ||
    exists(dir, path.join('.github', 'PULL_REQUEST_TEMPLATE', 'specs-driven.md'));
  items.push(item('pr-template', pr, '.github/PULL_REQUEST_TEMPLATE.md'));

  items.push(item('worktree-new', exists(dir, 'scripts/worktree-new.sh'), 'scripts/worktree-new.sh'));
  items.push(item('worktree-prune', exists(dir, 'scripts/worktree-prune.sh'), 'scripts/worktree-prune.sh'));
  items.push(item('worktree-doc', playbook.includes('.worktrees'), `${WORKSPACE}/PLAYBOOK.md`));

  items.push(item('guard', read(dir, 'scripts/guard.sh').includes('outside plan'), 'scripts/guard.sh'));
  items.push(item('pre-commit', hookLayerOk(dir), 'lefthook.yml'));
  const ciFile = ciWorkflow(dir);
  items.push(item('ci', ciReady(ciFile.text), ciFile.rel));
  items.push(item('gitleaks', read(dir, '.gitleaks.toml').includes('useDefault') && read(dir, 'scripts/guard.sh').includes('gitleaks git'), '.gitleaks.toml'));
  items.push(item('ci-gates', read(dir, 'scripts/ci-gates.sh').includes('eslint-disable'), 'scripts/ci-gates.sh'));
  items.push(item('git-hooks', read(dir, '.githooks/pre-commit').includes('pre-commit.sh'), '.githooks/pre-commit'));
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
        !agent.includes('Bash(git:*)')));
  items.push(item('agent-ready', agentReadyOk, '.github/workflows/agent-ready.yml'));
  const review = read(dir, '.github/workflows/agent-review.yml');
  const reviewCommon =
    review.includes('contents: read') &&
    review.includes('skills/reviewer/SKILL.md') &&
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
  items.push(item('agent-review', reviewCommon && reviewTool && !review.includes('<KIRO_CMD>') && !review.includes('<CURSOR_AGENT_CMD>'), '.github/workflows/agent-review.yml'));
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
    ...mcpFiles,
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
    if (exists(dir, path.join('skills', name, 'SKILL.md'))) {
      items.push(item(`cleanup:${name}`, true, path.join('skills', name, 'SKILL.md'), `warn: unused skill ${name}; safe to delete`));
    }
  }
  const drift = featureMapDrift(dir);
  items.push(item('feature-map-drift', drift.length === 0, `${WORKSPACE}/feature-map.md`, drift[0] ? `missing ${drift[0]}` : ''));

  const ok = items.every((entry) => entry.ok);
  return { ok, tool, items };
}
