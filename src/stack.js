import fs from 'node:fs';
import path from 'node:path';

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
  if (has(dir, '.codex') || has(dir, 'AGENTS.md')) tools.push('codex');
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

export function mutationSuggestion(stack) {
  if (stack.kinds.includes('node')) return 'npx stryker run';
  if (stack.kinds.includes('python')) return 'mutmut run';
  if (stack.kinds.includes('jvm')) return 'mvn org.pitest:pitest-maven:mutationCoverage';
  if (stack.kinds.includes('go')) return 'go-mutesting ./...';
  return '';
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
  let format = '<FORMAT_CMD>';
  let lint = '<LINT_CMD>';
  let typecheck = '<TYPECHECK_CMD>';
  let test = '<TEST_CMD>';
  let build = '<BUILD_CMD>';
  if (stack.kinds.includes('node')) {
    format = scriptOr(scripts, 'format', 'npm run format', format);
    lint = scriptOr(scripts, 'lint', 'npm run lint', lint);
    test = scriptOr(scripts, 'test', 'npm test', test);
    build = scriptOr(scripts, 'build', 'npm run build', build);
    if (stack.deps.typescript || scripts.typecheck) typecheck = scripts.typecheck ? 'npm run typecheck' : 'npx tsc --noEmit';
  } else if (stack.kinds.includes('python')) {
    lint = 'ruff check .';
    test = 'pytest';
    typecheck = 'mypy .';
  } else if (stack.kinds.includes('go')) {
    lint = 'golangci-lint run';
    test = 'go test ./...';
    build = 'go build ./...';
  } else if (stack.kinds.includes('jvm')) {
    const gradle = has(dir, 'gradlew') || has(dir, 'build.gradle') || has(dir, 'build.gradle.kts');
    test = gradle && !has(dir, 'pom.xml') ? './gradlew test' : 'mvn test';
    build = gradle && !has(dir, 'pom.xml') ? './gradlew build' : 'mvn -DskipTests package';
  } else if (stack.kinds.includes('flutter')) {
    test = 'flutter test';
    build = 'flutter build';
    lint = 'flutter analyze';
  }
  const mutation = mutationSuggestion(stack);
  const boundary = boundarySuggestion(stack);
  const lines = [
    '# Check mode only, for example `prettier --check`. Do not point this at a rewrite command.',
    `FORMAT_CMD=${format}`,
    `LINT_CMD=${lint}`,
    `TYPECHECK_CMD=${typecheck}`,
    `TEST_CMD=${test}`,
    `BUILD_CMD=${build}`,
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
