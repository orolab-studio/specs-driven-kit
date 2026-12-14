import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../src/config.js';
import { staticRequiredChecks } from '../src/ruleset.js';

const bin = fileURLToPath(new URL('../bin/specs-driven-kit.js', import.meta.url));
const put = (dir, rel, value, mode) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode });
};
const get = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const git = (cwd, ...args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
};
const run = (cwd, args, env = {}) => spawnSync(process.execPath, [bin, ...args], {
  cwd, encoding: 'utf8', env: { ...process.env, SDK_SKIP_GH: '1', ...env },
});
const setup = (dir, extra = []) => {
  const result = run(dir, ['setup', '--yes', '--owner', 'owner', ...extra]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
};
function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-detection-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'main');
  return fs.realpathSync(dir);
}

test('init detects pnpm filtered workspace commands, validates paths and preserves human fills', (t) => {
  const dir = project(t);
  put(dir, 'package.json', { packageManager: 'pnpm@10.30.3', private: true, scripts: { lint: 'eslint .' }, devDependencies: { typescript: '*' } });
  put(dir, 'package-lock.json', '{}'); // packageManager is authoritative.
  put(dir, 'pnpm-workspace.yaml', "packages:\n  - 'services/*'\n  - 'packages/*'\n  - '!packages/legacy'\n");
  put(dir, 'services/site/package.json', { name: '@x/site', dependencies: { next: '*' } });
  put(dir, 'packages/base/package.json', { name: '@x/base', scripts: { test: 'node --test' } });
  put(dir, 'packages/legacy/package.json', { name: '@x/legacy', scripts: { test: 'node --test' }, dependencies: { fastify: '*' } });
  put(dir, 'packages/not-a-package/.gitkeep', '');
  put(dir, '.prettierrc', '{}');
  put(dir, 'AGENTS.md', '# Owner\n\n- Test: `pnpm --filter @x/base run test`\n');
  setup(dir, ['--tool', 'claude', '--platform', 'fullstack']);
  const env = get(dir, 'scripts/commands.env');
  assert.match(env, /^# guessed by setup: LINT_CMD=pnpm run lint\nLINT_CMD=pnpm run lint$/m);
  assert.match(env, /^TEST_CMD=pnpm --filter @x\/base run test$/m);
  assert.match(env, /^TYPECHECK_CMD=$/m, 'no root tsconfig');
  assert.match(env, /^FORMAT_CMD=$/m, 'config alone is not an installed formatter');
  assert.deepEqual(readConfig(dir).modules, { web: 'services/site' });
  assert.match(get(dir, 'specs-driven/config.yaml'), /# guessed by setup: modules.web=services\/site/);
  assert.doesNotMatch(get(dir, 'AGENTS.md'), /apps\/api|<DB_ROOT>/);
  const replaced = run(dir, ['fill', 'TEST_CMD=pnpm --filter @x/base test', 'modules.web=packages/base']);
  assert.equal(replaced.status, 0, replaced.stderr + replaced.stdout);
  assert.match(replaced.stdout, /overwrote guess TEST_CMD/);
  assert.match(replaced.stdout, /overwrote guess modules.web/);
  assert.match(get(dir, 'AGENTS.md'), /^# Owner\n\n- Test: `pnpm --filter @x\/base run test`/);
  assert.match(get(dir, 'AGENTS.md'), /^- Test: `pnpm --filter @x\/base test`$/m);
  const edit = run(dir, ['fill', 'TEST_CMD=pnpm --filter @x/site test', 'modules.web=services/site']);
  assert.match(edit.stdout, /kept TEST_CMD/);
  assert.match(edit.stdout, /kept modules.web/);
  assert.equal(readConfig(dir).modules.web, 'packages/base');
  assert.equal(run(dir, ['fill', 'modules.db=no/such/path']).status, 1);
  assert.notEqual(run(dir, ['setup', '--yes', '--module-paths', 'db=no/such/path']).status, 0);
});

test('editing a guessed value by hand removes permission to replace it', (t) => {
  const dir = project(t);
  put(dir, 'package.json', { scripts: { test: 'node --test' }, dependencies: { react: '*' } });
  put(dir, 'src/index.js', '');
  setup(dir, ['--levels', '1']);
  put(dir, 'frontend/app.js', '');
  const file = 'scripts/commands.env';
  put(dir, file, get(dir, file).replace(/^TEST_CMD=.*$/m, 'TEST_CMD=make test'));
  const cfg = 'specs-driven/config.yaml';
  put(dir, cfg, get(dir, cfg).replace('web: "src"', 'web: "frontend"'));
  const changed = run(dir, ['fill', 'TEST_CMD=npm test', 'modules.web=src']);
  assert.equal(changed.status, 0, changed.stderr);
  assert.match(changed.stdout, /kept TEST_CMD/);
  assert.match(changed.stdout, /kept modules.web/);
});

test('single-tool JS setup narrows CODEOWNERS and registries and creates no L7 skill folder', (t) => {
  const dir = project(t);
  put(dir, 'package.json', { packageManager: 'pnpm@10', dependencies: { next: '*' } });
  put(dir, 'tsconfig.json', '{}');
  setup(dir, ['--levels', '6', '--tool', 'claude', '--platform', 'frontend']);
  const owners = get(dir, '.github/CODEOWNERS');
  assert.match(owners, /\/\.claude\/|tsconfig\*\.json/);
  assert.doesNotMatch(owners, /\/\.(?:codex|cursor|kiro)\/|ruff\.toml|golangci|rubocop|phpstan|biome|stryker|dependency-cruiser/);
  const settings = JSON.parse(get(dir, '.claude/settings.json'));
  assert.deepEqual(settings.sandbox.network.allowedDomains, ['github.com', '*.github.com', '*.githubusercontent.com', 'registry.npmjs.org']);
  assert.equal(fs.existsSync(path.join(dir, '.claude/skills/parallel-batch')), false);
});

test('setup does not call an unrelated AGENTS.md an edited kit file', (t) => {
  const dir = project(t);
  put(dir, 'apps/api/AGENTS.md', 'mine\n');
  setup(dir, ['--tool', 'claude', '--platform', 'frontend']);
  const result = run(dir, ['setup', '--yes', '--verbose', '--tool', 'claude', '--platform', 'frontend']);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /kept apps\/api\/AGENTS\.md/);
  assert.equal(get(dir, 'apps/api/AGENTS.md'), 'mine\n');
});

test('ruleset verifies SSH alias origin and actual job names, and skips non-integration default', (t) => {
  const dir = project(t);
  setup(dir, ['--levels', '5']);
  const workflow = 'name: verification\non: [pull_request, push]\njobs:\n  unit:\n    name: Unit tests\n    runs-on: ubuntu-latest\n    steps:\n      - run: bash scripts/ci-gates.sh test\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: bash scripts/ci-gates.sh lint\n';
  put(dir, '.github/workflows/ci.yml', workflow);
  git(dir, 'remote', 'add', 'origin', 'git@work:org/repo.git');
  put(dir, 'fake-bin/gh', `#!/bin/sh
case "$*" in
  "repo view --json"*) echo '{"nameWithOwner":"org/repo","defaultBranchRef":{"name":"main"},"url":"https://github.com/org/repo"}';;
  "pr list"*) printf '%s' "$MERGES";;
  "api --method POST "*) cat > payload.json;;
  "api "*) ;;
  *) exit 1;;
esac
`, 0o755);
  const env = { PATH: `${path.join(dir, 'fake-bin')}:${process.env.PATH}` };
  const declined = run(dir, ['ruleset'], { ...env, MERGES: JSON.stringify([{ baseRefName: 'develop' }]) });
  assert.match(declined.stdout, /could not confirm main is the integration branch/);
  assert.equal(fs.existsSync(path.join(dir, 'payload.json')), false);
  const applied = run(dir, ['ruleset'], { ...env, MERGES: JSON.stringify([{ baseRefName: 'main' }]) });
  assert.match(applied.stdout, /Unit tests, lint/);
  const payload = JSON.parse(get(dir, 'payload.json'));
  assert.deepEqual(payload.conditions.ref_name.include, ['refs/heads/main']);
  assert.deepEqual(payload.rules.find((rule) => rule.type === 'required_status_checks').parameters.required_status_checks,
    [{ context: 'Unit tests' }, { context: 'lint' }]);
  assert.deepEqual(staticRequiredChecks(workflow.replace('on: [pull_request, push]', 'on:\n  pull_request:\n    branches: [develop]'), 'main'), []);
  assert.deepEqual(staticRequiredChecks(workflow.replace('  unit:', '  unit:\n    strategy:\n      matrix:\n        platform: [linux, mac]'), 'main'), []);
});
