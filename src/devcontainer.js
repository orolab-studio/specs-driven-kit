import fs from 'node:fs';
import path from 'node:path';
import { PLATFORMS, packageRoot } from './constants.js';
import { detectStack } from './stack.js';

function template(rel) {
  return fs.readFileSync(path.join(packageRoot, 'templates', 'devcontainer', rel), 'utf8');
}

function has(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

const IMAGES = {
  node: 'mcr.microsoft.com/devcontainers/javascript-node:22',
  python: 'mcr.microsoft.com/devcontainers/python:3.12',
  go: 'mcr.microsoft.com/devcontainers/go:1.23',
  jvm: 'mcr.microsoft.com/devcontainers/java:21',
};

// Hosts each toolchain needs to install dependencies. Nothing else is allowed.
const REGISTRY_HOSTS = {
  node: ['registry.npmjs.org'],
  python: ['pypi.org', 'files.pythonhosted.org'],
  go: ['proxy.golang.org', 'sum.golang.org'],
  jvm: ['repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org'],
  flutter: ['pub.dev', 'storage.googleapis.com'],
};

// The selected agent's own API hosts. Add more if the agent cannot connect.
const TOOL_HOSTS = {
  claude: ['api.anthropic.com', 'statsig.anthropic.com', 'statsig.com', 'sentry.io'],
  codex: ['api.openai.com', 'chatgpt.com', 'auth.openai.com'],
  cursor: ['api2.cursor.sh', 'cursor.com'],
  kiro: ['kiro.dev', 'prod.us-east-1.auth.desktop.kiro.dev'],
};

export function repoName(dir) {
  const base = path.basename(path.resolve(dir)).replace(/[^A-Za-z0-9._-]/g, '-');
  return base || 'workspace';
}

function nodeInstall(dir) {
  if (!has(dir, 'package.json')) return '';
  if (has(dir, 'pnpm-lock.yaml')) return 'corepack enable && pnpm install --frozen-lockfile';
  if (has(dir, 'yarn.lock')) return 'corepack enable && yarn install --frozen-lockfile';
  if (has(dir, 'bun.lockb') || has(dir, 'bun.lock')) return 'npm install -g bun && bun install';
  if (has(dir, 'package-lock.json') || has(dir, 'npm-shrinkwrap.json')) return 'npm ci';
  return 'npm install';
}

function pythonInstall(dir) {
  if (has(dir, 'poetry.lock')) return 'pip install poetry && poetry install';
  if (has(dir, 'uv.lock')) return 'pip install uv && uv sync';
  if (has(dir, 'requirements.txt')) return 'pip install -r requirements.txt';
  if (has(dir, 'pyproject.toml')) return 'pip install -e .';
  return '';
}

function jvmInstall(dir) {
  if (has(dir, 'gradlew')) return './gradlew --no-daemon dependencies';
  if (has(dir, 'pom.xml')) return 'mvn -B -q dependency:resolve';
  return '';
}

/**
 * Pick the dev container image, install command, and firewall hosts from the
 * detected stack, the selected platforms, and the selected tools. A value the
 * kit cannot know (empty `image`) stays a placeholder for /sdk:init to fill.
 */
export function detectDevcontainer(dir, { platforms = [], tools = [] } = {}) {
  const stack = detectStack(dir);
  const kinds = stack.kinds;
  const web = platforms.some((name) => PLATFORMS[name]?.areas.includes('web'));
  let kind = ['node', 'python', 'go', 'jvm', 'flutter'].find((name) => kinds.includes(name)) || '';
  if (!kind && web) kind = 'node';
  const image = IMAGES[kind] || '';
  const install = kind === 'node' ? nodeInstall(dir) : kind === 'python' ? pythonInstall(dir) : kind === 'go' && has(dir, 'go.mod') ? 'go mod download' : kind === 'jvm' ? jvmInstall(dir) : '';
  const registries = kind ? REGISTRY_HOSTS[kind] : [...new Set(Object.values(REGISTRY_HOSTS).flat())];
  if (kind === 'node' && has(dir, 'yarn.lock')) registries.push('registry.yarnpkg.com');
  const hosts = ['github.com', 'api.github.com', ...registries, ...tools.flatMap((tool) => TOOL_HOSTS[tool] || [])];
  return { kind, image, install, hosts: [...new Set(hosts)], name: repoName(dir) };
}

export function renderFirewallAllow(info) {
  const lines = template('firewall-allow.txt').split('\n').filter((line) => line.startsWith('#'));
  return `${lines.join('\n')}\n${info.hosts.join('\n')}\n`;
}

export function renderDevcontainer(info, tools) {
  const config = JSON.parse(template('devcontainer.json'));
  config.name = info.name;
  config.workspaceFolder = `/workspaces/${info.name}`;
  if (info.image) config.image = info.image;
  if (info.install) config.postCreateCommand = info.install;
  else if (info.image) delete config.postCreateCommand;
  if (tools.includes('claude')) {
    // Anthropic's feature installs the CLI and needs Node on the image.
    config.features = {
      ...(info.kind === 'node' ? {} : { 'ghcr.io/devcontainers/features/node:1': {} }),
      'ghcr.io/anthropics/devcontainer-features/claude-code:1': {},
    };
    config.customizations.vscode.extensions = ['anthropic.claude-code'];
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}

const PLACEHOLDER_FILES = ['.devcontainer/devcontainer.json', 'specs-driven/PLAYBOOK.md'];

// Fill leftover <REPO_NAME>, <CI_IMAGE>, <INSTALL_CMD> in files that already exist.
export function fillDevcontainerPlaceholders(dir, info) {
  const values = { '<REPO_NAME>': info.name, '<CI_IMAGE>': info.image, '<INSTALL_CMD>': info.install };
  const filled = [];
  for (const rel of PLACEHOLDER_FILES) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) continue;
    let text = fs.readFileSync(file, 'utf8');
    const before = text;
    for (const [token, value] of Object.entries(values)) {
      if (value && !/["\\\n\r]/.test(value)) text = text.replaceAll(token, value);
    }
    if (text !== before) {
      fs.writeFileSync(file, text);
      filled.push(rel);
    }
  }
  return filled;
}
