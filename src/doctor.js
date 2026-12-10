import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from './config.js';
import { LEGACY_LEVEL, levelOf } from './levels.js';
import { enabledModules, moduleDoctorLines } from './modules.js';
import { detectStack, mutationSuggestion } from './stack.js';

function reportProject(dir, out) {
  if (!dir || !out) return;
  for (const line of moduleDoctorLines(enabledModules(readConfig(dir)), { dir })) out.write(`${line}\n`);
  const envFile = path.join(dir, 'scripts', 'commands.env');
  if (!fs.existsSync(envFile)) return;
  const envText = fs.readFileSync(envFile, 'utf8');
  const envLines = envText.split('\n');
  for (let index = 0; index < envLines.length; index += 1) {
    const match = envLines[index].match(/^(FORMAT_CMD|LINT_CMD|TYPECHECK_CMD|TEST_CMD|BUILD_CMD|MUTATION_CMD)=(.*)$/);
    if (!match || (match[2].trim() && !match[2].includes('<'))) continue;
    const previous = envLines[index - 1] || '';
    const suggested = previous.startsWith('# suggested')
      ? previous.replace(/^# suggested[^:]*:\s*/, '')
      : match[1] === 'MUTATION_CMD'
        ? mutationSuggestion(detectStack(dir)) || 'see scripts/commands.env'
        : '';
    if (suggested) out.write(`warn: ${match[1]} empty. Suggested: ${suggested}\n`);
  }
}

const TOOL_BIN = { claude: 'claude', codex: 'codex', kiro: 'kiro', cursor: 'cursor' };

const INSTALL = {
  brew: {
    git: 'brew install git',
    gh: 'brew install gh',
    jq: 'brew install jq',
    gitleaks: 'brew install gitleaks',
    lefthook: 'brew install lefthook',
    claude: 'brew install --cask claude-code',
    codex: 'brew install codex',
    kiro: 'Install Kiro from https://kiro.dev and put `kiro` on PATH',
    cursor: 'Install Cursor from https://cursor.com and put `cursor` on PATH',
  },
  apt: {
    git: 'sudo apt-get update && sudo apt-get install -y git',
    gh: 'sudo apt-get update && sudo apt-get install -y gh',
    jq: 'sudo apt-get update && sudo apt-get install -y jq',
    gitleaks: 'sudo apt-get update && sudo apt-get install -y gitleaks',
    lefthook:
      'Lefthook is not in the default apt repositories. Official install: curl -1sLf \'https://dl.cloudsmith.io/public/evilmartians/lefthook/setup.deb.sh\' | sudo -E bash && sudo apt-get install -y lefthook',
    claude: 'curl -fsSL https://claude.ai/install.sh | bash',
    codex: 'npm install -g @openai/codex',
    kiro: 'Install Kiro from https://kiro.dev and put `kiro` on PATH',
    cursor: 'Install Cursor from https://cursor.com and put `cursor` on PATH',
  },
  winget: {
    git: 'winget install --id Git.Git -e',
    gh: 'winget install --id GitHub.cli -e',
    jq: 'winget install --id jqlang.jq -e',
    gitleaks: 'winget install --id Gitleaks.Gitleaks -e',
    lefthook: 'winget install --id evilmartians.lefthook -e',
    claude: 'winget install --id Anthropic.ClaudeCode -e',
    codex: 'npm install -g @openai/codex',
    kiro: 'Install Kiro from https://kiro.dev and put `kiro` on PATH',
    cursor: 'Install Cursor from https://cursor.com and put `cursor` on PATH',
  },
};

export function packageManager(platform = process.platform) {
  if (platform === 'darwin') return 'brew';
  if (platform === 'win32') return 'winget';
  return 'apt';
}

export function installCommand(tool, platform = process.platform) {
  const manager = packageManager(platform);
  return INSTALL[manager][tool] || INSTALL.apt[tool] || `install ${tool}`;
}

export function canRunInstall(command) {
  const first = String(command || '').trim().split(/\s*(?:&&|\||;)\s*/)[0].trim();
  return /^(sudo|brew|apt|apt-get|npm|npx|curl|winget|go|pip|pipx)\b/.test(first);
}

function defaultWhich(bin, env) {
  const found = spawnSync('which', [bin], { env, encoding: 'utf8' });
  return found.status === 0 && Boolean((found.stdout || '').trim());
}

function defaultSpawn(command, env) {
  return spawnSync('bash', ['-lc', command], { env, encoding: 'utf8' });
}

export async function runDoctor({
  tool,
  tools,
  stdout,
  stderr,
  isTTY = false,
  yes = false,
  env = process.env,
  ask,
  which = defaultWhich,
  spawn = defaultSpawn,
  authStatus,
  platform = process.platform,
  dir,
} = {}) {
  const loggedIn = authStatus || ((runtime) => spawnSync('gh', ['auth', 'status'], { env: runtime, encoding: 'utf8' }).status === 0);
  const out = stdout || process.stdout;
  const err = stderr || process.stderr;
  reportProject(dir, out);
  // gitleaks and lefthook run in the git hooks, which start at L2.
  let level = LEGACY_LEVEL;
  try {
    level = (dir && levelOf(readConfig(dir))) || LEGACY_LEVEL;
  } catch {
    // A broken config is reported by sdk check; doctor checks everything.
  }
  const checks = [
    ['git', 'git'],
    ['gh', 'gh'],
    ['jq', 'jq'],
    ...(level >= 2 ? [['gitleaks', 'gitleaks'], ['lefthook', 'lefthook']] : []),
  ];
  const names = Array.isArray(tools) && tools.length ? tools : tool ? [tool] : [];
  for (const name of names) {
    const bin = TOOL_BIN[name];
    if (bin) checks.push([name, bin]);
  }
  const missing = [];
  for (const [name, command] of checks) {
    if (!which(command, env)) missing.push(name);
  }
  const ghMissing = missing.includes('gh');
  let authFailed = false;
  if (!ghMissing && which('gh', env)) {
    if (!loggedIn(env)) {
      authFailed = true;
      missing.push('gh-auth');
    }
  }
  if (missing.length === 0) {
    out.write('doctor: ok\n');
    return 0;
  }
  const ci = Boolean(env.CI || env.GITHUB_ACTIONS);
  const mayInstall = Boolean(isTTY) && !ci;
  for (const name of missing) {
    if (name === 'gh-auth') {
      err.write('doctor: gh is installed but not logged in. Run: gh auth login\n');
      continue;
    }
    const command = installCommand(name, platform);
    err.write(`doctor: missing ${name}. Install: ${command}\n`);
    let install = false;
    if (mayInstall && yes) install = true;
    else if (mayInstall && ask) {
      const answer = await ask(`Install ${name} with \`${command}\`? [y/N] `);
      install = /^y(es)?$/i.test(String(answer || '').trim());
    }
    if (!install) continue;
    if (!canRunInstall(command)) {
      err.write(`doctor: not running that install. Follow the instructions above for ${name}.\n`);
      continue;
    }
    const result = spawn(command, env);
    if (result.status !== 0) {
      err.write(`doctor: install failed for ${name}\n`);
    }
  }
  const still = [];
  for (const [name, command] of checks) {
    if (!which(command, env)) still.push(name);
  }
  if (!still.includes('gh') && which('gh', env)) {
    if (!loggedIn(env)) still.push('gh-auth');
  } else if (authFailed && !still.includes('gh')) {
    still.push('gh-auth');
  }
  if (still.length) {
    err.write(`doctor: missing ${still.join(', ')}\n`);
    return 1;
  }
  out.write('doctor: ok\n');
  return 0;
}
