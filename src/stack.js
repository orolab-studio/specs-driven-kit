import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_MODULES } from './constants.js';
import { detectedPackageManager, workspacePackages } from './workspaces.js';

function onPath(bin) {
  return spawnSync('which', [bin], { encoding: 'utf8' }).status === 0;
}

function readJson(dir, rel) {
  const file = path.join(dir, rel);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function has(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

export function detectTools(dir) {
  const tools = [];
  if (has(dir, '.claude') || has(dir, 'CLAUDE.md')) tools.push('claude');
  if (has(dir, '.cursor')) tools.push('cursor');
  if (has(dir, '.codex') || has(dir, '.agents')) tools.push('codex');
  if (has(dir, '.kiro')) tools.push('kiro');
  return tools;
}

function dependencies(manifest) {
  return { ...(manifest.dependencies || {}), ...(manifest.devDependencies || {}), ...(manifest.peerDependencies || {}) };
}

const WEB = /^(react|react-dom|vue|svelte|next|nuxt|@angular\/core|astro)$/;
const BACKEND = /^(express|fastify|koa|hono|@nestjs\/core)$/;
const MOBILE = /^(react-native|expo)$/;
const hasDep = (manifest, pattern) => Object.keys(dependencies(manifest)).some((name) => pattern.test(name));

export function detectStack(dir) {
  const pkg = readJson(dir, 'package.json') || {};
  const packages = workspacePackages(dir, pkg);
  const deps = Object.assign({}, ...packages.map(({ manifest }) => dependencies(manifest)), dependencies(pkg));
  const dep = (re) => Object.keys(deps).some((name) => re.test(name));
  const kinds = [];
  if (has(dir, 'package.json') || packages.length) kinds.push('node');
  if (has(dir, 'pyproject.toml') || has(dir, 'requirements.txt') || has(dir, 'setup.py')) kinds.push('python');
  if (has(dir, 'go.mod')) kinds.push('go');
  if (has(dir, 'pom.xml') || has(dir, 'build.gradle') || has(dir, 'build.gradle.kts')) kinds.push('jvm');
  if (has(dir, 'pubspec.yaml')) kinds.push('flutter');
  if (has(dir, 'Cargo.toml')) kinds.push('rust');
  if (has(dir, 'Gemfile')) kinds.push('ruby');
  if (has(dir, 'composer.json')) kinds.push('php');
  const dirExists = (rel) => validModulePath(dir, rel);
  const areas = [];
  if (dep(WEB) || has(dir, 'index.html') || dirExists('apps/web')) areas.push('web');
  if (kinds.some((kind) => ['python', 'go', 'jvm', 'rust', 'ruby', 'php'].includes(kind)) || dep(BACKEND) || dirExists('apps/api')) areas.push('backend');
  if (has(dir, 'prisma/schema.prisma') || dirExists('db') || dirExists('migrations')) areas.push('db');
  if (has(dir, 'pubspec.yaml') || dirExists('android') || dirExists('ios') || dep(MOBILE) || dirExists('apps/mobile')) areas.push('mobile');
  return { kinds, areas, scripts: pkg.scripts || {}, deps, rootDeps: dependencies(pkg), packageManager: detectedPackageManager(dir, pkg), workspacePackages: packages };
}

export function platformsFromAreas(areas) {
  const set = new Set(areas);
  const platforms = [];
  if (set.has('web') && (set.has('backend') || set.has('db'))) platforms.push('fullstack');
  else if (set.has('web')) platforms.push('frontend');
  else if (set.has('backend') || set.has('db')) platforms.push('backend');
  if (set.has('mobile')) platforms.push('mobile');
  return platforms;
}

export function detectPlatforms(dir) {
  const platforms = platformsFromAreas(detectStack(dir).areas);
  return platforms.length ? platforms : ['fullstack'];
}

export function mutationSuggestion(stack) {
  if (stack.kinds.includes('node')) return 'npx stryker run';
  if (stack.kinds.includes('python')) return 'mutmut run';
  if (stack.kinds.includes('jvm')) return 'mvn org.pitest:pitest-maven:mutationCoverage';
  if (stack.kinds.includes('go')) return 'go-mutesting ./...';
  return '';
}

// A module must be an actual directory inside this checkout. Reject absolute
// paths, dot-dot segments and symlinked folders that leave the checkout.
export function validModulePath(dir, rel) {
  if (typeof rel !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(rel) || rel.startsWith('/') || rel.split('/').includes('..')) return false;
  try {
    const root = fs.realpathSync(dir);
    const full = fs.realpathSync(path.join(dir, rel));
    return (full === root || full.startsWith(`${root}${path.sep}`)) && fs.statSync(full).isDirectory();
  } catch { return false; }
}

export function detectModules(dir, stack = detectStack(dir)) {
  const modules = {};
  const choose = (area, candidates = [], pattern) => {
    const known = [DEFAULT_MODULES[area], ...candidates].find((rel) => validModulePath(dir, rel));
    if (known) return known;
    if (pattern) {
      const matches = stack.workspacePackages.filter(({ manifest }) => hasDep(manifest, pattern));
      if (matches.length === 1) return matches[0].rel;
    }
    return '';
  };
  const rootCode = ['src', 'app'].filter((rel) => validModulePath(dir, rel));
  const picks = {
    web: choose('web', ['web', 'frontend'], WEB) || (stack.areas.includes('web') ? rootCode[0] : ''),
    backend: choose('backend', ['api', 'server', 'backend'], BACKEND) || (stack.areas.includes('backend') ? rootCode[0] : ''),
    db: choose('db', ['prisma', 'migrations']),
    mobile: choose('mobile', ['mobile'], MOBILE) || (stack.kinds.includes('flutter') && validModulePath(dir, 'lib') ? 'lib' : ''),
  };
  for (const [area, rel] of Object.entries(picks)) if (rel) modules[area] = rel;
  return modules;
}

function textHas(dir, name, files) {
  const needle = name.toLowerCase();
  return files.some((rel) => {
    const full = path.join(dir, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
    const text = fs.readFileSync(full, 'utf8').toLowerCase();
    let from = 0;
    while (from < text.length) {
      const at = text.indexOf(needle, from);
      if (at === -1) return false;
      const before = at === 0 ? '' : text[at - 1];
      const after = text[at + needle.length] || '';
      if (!/[a-z0-9_-]/i.test(before) && !/[a-z0-9_-]/i.test(after)) return true;
      from = at + needle.length;
    }
    return false;
  });
}

function commandLine(key, value, suggestion) {
  if (value) return [`${key}=${value}`];
  return [`# suggested ${key}: ${suggestion}`, `${key}=`];
}

export function boundarySuggestion(stack) {
  if (stack.kinds.includes('node')) return 'npx depcruise --validate .dependency-cruiser.cjs';
  if (stack.kinds.includes('python')) return 'lint-imports';
  if (stack.kinds.includes('jvm')) return 'mvn -Dtest=ArchitectureTest test';
  if (stack.kinds.includes('go')) return 'go-arch-lint check';
  if (stack.kinds.includes('php')) return 'deptrac analyze';
  return '';
}

const scriptName = /^[a-zA-Z0-9:_-]+$/;

function runScript(manager, name, pkg) {
  if (!scriptName.test(name)) return '';
  if (!pkg) return manager === 'npm' && name === 'test' ? 'npm test' : `${manager} run ${name}`;
  if (manager === 'pnpm') {
    const alias = pkg.manifest.name;
    if (typeof alias === 'string' && /^(?:@[a-z0-9_~-]+\/)?[a-z0-9_.~-]+$/i.test(alias)) return `pnpm --filter ${alias} run ${name}`;
    return `pnpm --dir ${pkg.rel} run ${name}`;
  }
  if (manager === 'npm') return `npm --workspace ${pkg.rel} run ${name}`;
  // Yarn/Bun workspaces have different path and name selectors. Do not guess.
  return '';
}

function installedFormatter(dir, rel, script) {
  const parts = script.trim().match(/^(prettier|biome|dprint|eslint)\b(.*)$/);
  if (!parts || !/(?:^|\s)(?:--check|check)(?:\s|$)/.test(parts[2]) || /(?:--write|--fix|[;&|<>$`])/.test(parts[2])) return false;
  return has(dir, path.join(rel || '', 'node_modules', '.bin', parts[1])) ||
    has(dir, path.join('node_modules', '.bin', parts[1])) || onPath(parts[1]);
}

function guessedScripts(dir, stack) {
  const root = stack.scripts;
  const usable = (name, value) => typeof value === 'string' && value.trim() && !(name === 'test' && /(?:Error: no test specified|no tests? specified)/i.test(value));
  const select = (...keys) => {
    const key = keys.find((name) => usable(name, root[name]));
    if (key) return runScript(stack.packageManager, key);
    const candidates = stack.workspacePackages.flatMap((pkg) => {
      const key = keys.find((name) => usable(name, pkg.manifest.scripts?.[name]));
      return key ? [{ key, pkg }] : [];
    });
    return candidates.length === 1 ? runScript(stack.packageManager, candidates[0].key, candidates[0].pkg) : '';
  };
  const formatKeys = ['format:check', 'check:format', 'format'];
  const formatted = formatKeys.find((name) => typeof root[name] === 'string' && installedFormatter(dir, '', root[name]));
  const formatCandidates = formatted ? [] : stack.workspacePackages.flatMap((pkg) => {
    const key = formatKeys.find((name) => typeof pkg.manifest.scripts?.[name] === 'string' && installedFormatter(dir, pkg.rel, pkg.manifest.scripts[name]));
    return key ? [{ key, pkg }] : [];
  });
  const format = formatted ? runScript(stack.packageManager, formatted) :
    formatCandidates.length === 1 ? runScript(stack.packageManager, formatCandidates[0].key, formatCandidates[0].pkg) : '';
  const typescript = has(dir, 'tsconfig.json') && (has(dir, 'node_modules/.bin/tsc') || onPath('tsc'));
  const execTsc = { pnpm: 'pnpm exec tsc --noEmit', npm: 'npx --no-install tsc --noEmit', yarn: 'yarn exec tsc --noEmit', bun: 'bun run tsc --noEmit' };
  return { format, lint: select('lint'), test: select('test'), build: select('build'), typecheck: select('typecheck', 'type-check') || (typescript ? execTsc[stack.packageManager] : '') };
}

export const guessMarker = (key, value) => `# guessed by setup: ${key}=${value}`;

export function renderCommandsEnv(dir, stack = detectStack(dir)) {
  const scripts = stack.scripts || {};
  const pyFiles = ['pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'setup.py'];
  let format = '<FORMAT_CMD>';
  let lint = '<LINT_CMD>';
  let typecheck = '<TYPECHECK_CMD>';
  let test = '<TEST_CMD>';
  let build = '<BUILD_CMD>';
  const suggestions = {};
  if (stack.kinds.includes('node')) {
    ({ format, lint, typecheck, test, build } = guessedScripts(dir, stack));
    if (!typecheck && has(dir, 'tsconfig.json')) suggestions.TYPECHECK_CMD = 'run the installed TypeScript compiler with --noEmit';
  } else if (stack.kinds.includes('python')) {
    lint = textHas(dir, 'ruff', pyFiles) || onPath('ruff') ? 'ruff check .' : '';
    typecheck = textHas(dir, 'mypy', pyFiles) || onPath('mypy') ? 'mypy .' : '';
    test = textHas(dir, 'pytest', pyFiles) || onPath('pytest') ? 'pytest' : '';
    if (!lint) suggestions.LINT_CMD = 'ruff check .';
    if (!typecheck) suggestions.TYPECHECK_CMD = 'mypy .';
    if (!test) suggestions.TEST_CMD = 'pytest';
    format = '';
    build = '';
  } else if (stack.kinds.includes('go')) {
    lint = onPath('golangci-lint') ? 'golangci-lint run' : '';
    test = onPath('go') ? 'go test ./...' : '';
    build = onPath('go') ? 'go build ./...' : '';
    if (!lint) suggestions.LINT_CMD = 'golangci-lint run';
    if (!test) suggestions.TEST_CMD = 'go test ./...';
    if (!build) suggestions.BUILD_CMD = 'go build ./...';
    format = '';
  } else if (stack.kinds.includes('jvm')) {
    const gradle = has(dir, 'gradlew') || has(dir, 'build.gradle') || has(dir, 'build.gradle.kts');
    const mvn = !gradle || has(dir, 'pom.xml');
    if (mvn && (onPath('mvn') || has(dir, 'mvnw'))) {
      test = 'mvn test';
      build = 'mvn -DskipTests package';
    } else if (onPath('gradle') || has(dir, 'gradlew')) {
      test = './gradlew test';
      build = './gradlew build';
    } else {
      test = '';
      build = '';
      suggestions.TEST_CMD = gradle ? './gradlew test' : 'mvn test';
      suggestions.BUILD_CMD = gradle ? './gradlew build' : 'mvn -DskipTests package';
    }
    format = '';
    lint = '';
    typecheck = '';
  } else if (stack.kinds.includes('flutter')) {
    test = onPath('flutter') ? 'flutter test' : '';
    build = onPath('flutter') ? 'flutter build' : '';
    lint = onPath('flutter') ? 'flutter analyze' : '';
    if (!test) suggestions.TEST_CMD = 'flutter test';
    format = '';
  }
  const filled = { FORMAT_CMD: format, LINT_CMD: lint, TYPECHECK_CMD: typecheck, TEST_CMD: test, BUILD_CMD: build };
  const body = ['FORMAT_CMD', 'LINT_CMD', 'TYPECHECK_CMD', 'TEST_CMD', 'BUILD_CMD'].flatMap((key) => {
    if (filled[key] === '' && suggestions[key]) return commandLine(key, '', suggestions[key]);
    if (filled[key] === '') return [`${key}=`];
    return filled[key].startsWith('<') ? [`${key}=${filled[key]}`] : [guessMarker(key, filled[key]), `${key}=${filled[key]}`];
  });
  const mutation = mutationSuggestion(stack);
  const boundary = boundarySuggestion(stack);
  const lines = [
    '# Check mode only, for example `prettier --check`. Do not point this at a rewrite command.',
    ...body,
    '# Optional. Not used by pre-commit. The command prints MUTATION_SCORE=<percent> or a trailing percent.',
    mutation ? `# suggested for this stack: ${mutation}` : '# JS: npx stryker run | Python: mutmut run | JVM: mvn org.pitest:pitest-maven:mutationCoverage | Go: go-mutesting ./...',
    'MUTATION_CMD=',
    'MUTATION_MIN=70',
    '# Optional regex with one capture group. Otherwise the gate reads MUTATION_SCORE= or a trailing percent.',
    'MUTATION_SCORE_REGEX=',
    '# Optional module boundary check. Empty skips.',
    boundary ? `# suggested for this stack: ${boundary}` : '# JS: npx depcruise --validate .dependency-cruiser.cjs | Python: lint-imports | PHP: deptrac analyze | JVM: ArchUnit | Go: go-arch-lint check',
    'BOUNDARY_CMD=',
    '',
  ];
  return lines.join('\n');
}
