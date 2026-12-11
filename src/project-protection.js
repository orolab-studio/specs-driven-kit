import fs from 'node:fs';
import path from 'node:path';

const REGISTRY_HOSTS = {
  node: ['registry.npmjs.org'],
  python: ['pypi.org', 'files.pythonhosted.org'],
  go: ['proxy.golang.org', 'sum.golang.org'],
  rust: ['crates.io', 'static.crates.io', 'index.crates.io'],
  jvm: ['repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org'],
  ruby: ['rubygems.org'],
  php: ['packagist.org', 'repo.packagist.org'],
  flutter: ['pub.dev', 'storage.googleapis.com'],
};

export function claudeSettingsFor(template, stack) {
  const settings = JSON.parse(template);
  settings.sandbox.network.allowedDomains = [
    'github.com', '*.github.com', '*.githubusercontent.com',
    ...new Set(stack.kinds.flatMap((kind) => REGISTRY_HOSTS[kind] || [])),
    ...(stack.kinds.includes('node') && stack.packageManager === 'yarn' ? ['registry.yarnpkg.com'] : []),
  ];
  return JSON.stringify(settings, null, 2);
}

const TOOL_PATHS = {
  'CLAUDE.md': 'claude',
  '/.claude/': 'claude',
  '/.cursor/': 'cursor',
  '/.kiro/': 'kiro',
  '/.codex/': 'codex',
  '/.agents/': 'codex',
};

const CONFIG_FILES = {
  'eslint.config.*': ['node', /^eslint\.config\./],
  '.eslintrc*': ['node', /^\.eslintrc/],
  'tsconfig*.json': ['node', /^tsconfig[^/]*\.json$/],
  '.prettierrc*': ['node', /^\.prettierrc/],
  'prettier.config.*': ['node', /^prettier\.config\./],
  'biome.json': ['node', /^biome\.json$/],
  'biome.jsonc': ['node', /^biome\.jsonc$/],
  '.stylelintrc*': ['node', /^\.stylelintrc/],
  '.dependency-cruiser*': ['node', /^\.dependency-cruiser/],
  'stryker.conf*': ['node', /^stryker\.conf/],
  'ruff.toml': ['python', /^ruff\.toml$/],
  '.golangci*': ['go', /^\.golangci/],
  '.rubocop.yml': ['ruby', /^\.rubocop\.yml$/],
  'phpstan*.neon*': ['php', /^phpstan[^/]*\.neon/],
};

// Protect selected agent folders, actual lint/build configuration and the
// kit paths enabled by the current adoption levels. Do not claim ownership
// of user language/tool configs for stacks the kit did not detect.
export function codeownersFor(template, dir, tools, levels, stack) {
  const configNames = ['', ...stack.workspacePackages.map((pkg) => pkg.rel)].flatMap((rel) => {
    try {
      return fs.readdirSync(path.join(dir, rel));
    } catch { return []; }
  });
  return template.split('\n').filter((line) => {
    const key = line.split(/\s/)[0];
    if (key in TOOL_PATHS) return tools.includes(TOOL_PATHS[key]);
    if (key in CONFIG_FILES) {
      const [kind, pattern] = CONFIG_FILES[key];
      return stack.kinds.includes(kind) && configNames.some((name) => pattern.test(name));
    }
    if (key === '/skills/' || (key === '.editorconfig' && !configNames.includes(key))) return false;
    if (['/.devcontainer/', '/.mcp.json'].includes(key)) return levels.includes(2) && (key !== '/.mcp.json' || tools.includes('claude'));
    if (['/.githooks/', '/lefthook.yml', '/.gitleaks.toml', '/.gitleaksignore', '/specs-driven/ruleset.json'].includes(key)) return levels.includes(5);
    if (key === '/specs-driven/agent-prompt.md') return levels.includes(8);
    return true;
  }).join('\n');
}
