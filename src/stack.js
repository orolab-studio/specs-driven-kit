import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_MODULES } from './constants.js';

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

export function detectStack(dir) {
  const pkg = readJson(dir, 'package.json') || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const names = Object.keys(deps);
  const dep = (re) => names.some((name) => re.test(name));
  const kinds = [];
  if (has(dir, 'package.json')) kinds.push('node');
  if (has(dir, 'pyproject.toml') || has(dir, 'requirements.txt') || has(dir, 'setup.py')) kinds.push('python');
  if (has(dir, 'go.mod')) kinds.push('go');
  if (has(dir, 'pom.xml') || has(dir, 'build.gradle') || has(dir, 'build.gradle.kts')) kinds.push('jvm');
  if (has(dir, 'pubspec.yaml')) kinds.push('flutter');
  const areas = [];
  if (dep(/^(react|react-dom|vue|svelte|next|nuxt|@angular\/core|astro)$/) || has(dir, 'index.html')) areas.push('web');
  if (
    kinds.some((kind) => kind === 'python' || kind === 'go' || kind === 'jvm') ||
    dep(/^(express|fastify|koa|hono|@nestjs\/core)$/)
  ) {
    areas.push('backend');
  }
  if (has(dir, 'prisma/schema.prisma') || has(dir, 'db') || has(dir, 'migrations')) areas.push('db');
  if (has(dir, 'pubspec.yaml') || has(dir, 'android') || has(dir, 'ios') || dep(/^(react-native|expo)$/)) {
    areas.push('mobile');
  }
  return { kinds, areas, scripts: pkg.scripts || {}, deps };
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

export function detectModules(dir) {
  const modules = {};
  const dirExists = (rel) => {
    const full = path.join(dir, rel);
    return fs.existsSync(full) && fs.statSync(full).isDirectory();
  };
  if (dirExists('src') && !dirExists('apps/web')) modules.web = 'src';
  if (dirExists('src') && !dirExists('apps/api')) modules.backend = 'src';
  if (!modules.web && dirExists('app') && !dirExists('apps/web')) modules.web = 'app';
  if (!modules.backend && dirExists('app') && !dirExists('apps/api')) modules.backend = 'app';
  if (dirExists('apps/web')) modules.web = 'apps/web';
  if (dirExists('apps/api')) modules.backend = 'apps/api';
  if (dirExists('db')) modules.db = 'db';
  if (dirExists('apps/mobile')) modules.mobile = 'apps/mobile';
  return { ...DEFAULT_MODULES, ...modules };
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

function scriptOr(scripts, name, command, fallback) {
  if (scripts && scripts[name]) return command;
  return fallback;
}

export function renderCommandsEnv(dir) {
  const stack = detectStack(dir);
  const scripts = stack.scripts || {};
  const pyFiles = ['pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'setup.py'];
  let format = '<FORMAT_CMD>';
  let lint = '<LINT_CMD>';
  let typecheck = '<TYPECHECK_CMD>';
  let test = '<TEST_CMD>';
  let build = '<BUILD_CMD>';
  const suggestions = {};
  if (stack.kinds.includes('node')) {
    format = scriptOr(scripts, 'format', 'npm run format', format);
    lint = scriptOr(scripts, 'lint', 'npm run lint', lint);
    test = scriptOr(scripts, 'test', 'npm test', test);
    build = scriptOr(scripts, 'build', 'npm run build', build);
    if (scripts.typecheck) typecheck = 'npm run typecheck';
    else if (stack.deps.typescript || onPath('tsc')) typecheck = 'npx tsc --noEmit';
    else {
      typecheck = '';
      suggestions.TYPECHECK_CMD = 'npx tsc --noEmit';
    }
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
    return [`${key}=${filled[key]}`];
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
