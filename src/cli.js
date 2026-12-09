import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin, stdout as processStdout } from 'node:process';
import { UsageError, parseArgs } from './args.js';
import { evaluate } from './check.js';
import { readConfig, selectedTools } from './config.js';
import { packageRoot } from './constants.js';
import { runDoctor } from './doctor.js';
import { parseTools } from './layout.js';
import { openDraft } from './github.js';
import { applyPlan, installGitHooks, linkCodexPrompts, parseAreas, parseModulePaths, planInit } from './scaffold.js';
import { detectTools } from './stack.js';
import { renderStatus } from './status.js';
import { applyChange, archiveChange, createChange, listChangeIds, validateChange, validateWorkspace } from './workspace.js';

const ALIASES = {
  setup: 'setup',
  init: 'setup',
  doctor: 'doctor',
  check: 'check',
  phase: 'phase',
  draft: 'draft',
  change: 'change',
  validate: 'validate',
  apply: 'apply',
  archive: 'archive',
  status: 'status',
  help: 'help',
};

function helpText() {
  return ['sdk setup   Install specs-driven-kit and check your tools', 'sdk check   Check the repo, the plan, and the gates', '', 'In the agent chat, type /sdk'].join('\n');
}

function distance(left, right) {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let prev = i - 1;
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const next = left[i - 1] === right[j - 1] ? prev : Math.min(prev, row[j], row[j - 1]) + 1;
      prev = row[j];
      row[j] = next;
    }
  }
  return row[right.length];
}

function suggestCommand(command) {
  let best = 'check';
  let score = 99;
  for (const name of ['setup', 'check']) {
    const next = distance(command, name);
    if (next < score) {
      score = next;
      best = name;
    }
  }
  return best;
}

function emit(stdout, flags, payload, text) {
  if (flags.json) stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  else if (text) stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

function resolveWorkdir(flags, rest, cwd) {
  const positionals = [...rest];
  if (flags.dir) return { dir: path.resolve(cwd, flags.dir), positionals };
  if (positionals.length) {
    const last = positionals[positionals.length - 1];
    if (last === '.' || last === '..' || last.includes('/') || last.startsWith('.')) {
      positionals.pop();
      return { dir: path.resolve(cwd, last), positionals };
    }
  }
  return { dir: cwd, positionals };
}

async function ask(question) {
  const rl = readline.createInterface({ input: stdin, output: processStdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function onlyChange(dir) {
  const ids = listChangeIds(dir);
  if (ids.length === 1) return ids[0];
  if (!ids.length) throw new UsageError('No open change.');
  throw new UsageError(`Pass an id. Open changes: ${ids.join(', ')}`);
}

function formatCheck(result) {
  const lines = result.items.map((entry) => {
    const flag = entry.detail?.startsWith('warn:') ? 'WARN' : entry.ok ? 'PASS' : 'MISS';
    return `${flag} ${entry.id} ${entry.path} ${entry.detail || ''}`.trim();
  });
  const missing = result.items.filter((entry) => !entry.ok).length;
  lines.push(`RESULT missing=${missing}`);
  return lines.join('\n');
}

function ensureReviewLabel(dir, tool, { isTTY, stdout }) {
  const name = `${tool}-review`;
  const auth = spawnSync('gh', ['auth', 'status'], { cwd: dir, encoding: 'utf8', timeout: 5000 });
  if (auth.status !== 0) {
    if (isTTY) stdout.write(`Create the ${name} label on GitHub, or run gh auth login and setup again.\n`);
    return;
  }
  spawnSync(
    'gh',
    ['label', 'create', name, '--color', '5319E7', '--description', 'Run an extra agent review', '--force'],
    { cwd: dir, encoding: 'utf8', timeout: 8000 },
  );
}

function detectOwner(dir) {
  const gh = spawnSync('gh', ['api', 'user', '--jq', '.login'], { cwd: dir, encoding: 'utf8', timeout: 4000 });
  const login = (gh.stdout || '').trim();
  if (gh.status === 0 && /^[A-Za-z0-9-]+$/.test(login)) return login;
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8' });
  const match = (remote.stdout || '').match(/github\.com[:/]([^/]+)\//);
  return match && !match[1].includes('<') ? match[1] : '';
}

function applyRuleset(dir) {
  const config = readConfig(dir);
  if (!config || String(config.owner || '').includes('<')) {
    return 'Ruleset not applied. Set the owner in specs-driven/config.yaml.\nFix: sdk setup';
  }
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8' });
  const match = (remote.stdout || '').trim().match(/github\.com[:/]([^/]+)\/([^/.]+)/);
  if (!match) return 'Ruleset not applied. This repo has no GitHub origin.\nFix: git remote add origin <url>';
  const file = path.join(dir, 'specs-driven', 'ruleset.json');
  const result = spawnSync(
    'gh',
    ['api', '--method', 'POST', '-H', 'Accept: application/vnd.github+json', `repos/${match[1]}/${match[2]}/rulesets`, '--input', file],
    { cwd: dir, encoding: 'utf8' },
  );
  if (result.status !== 0) return `Ruleset not applied.\nFix: gh auth login\n${(result.stderr || result.stdout || '').trim()}`;
  return 'Applied the GitHub ruleset.';
}

export async function main(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const cwd = io.cwd || process.cwd();
  const isTTY = io.isTTY ?? Boolean(stdin.isTTY);
  try {
    const { flags, positionals } = parseArgs(argv);
    if (flags.version) {
      const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
      stdout.write(`${pkg.version}\n`);
      return 0;
    }
    if (flags.help || positionals.length === 0 || positionals[0] === 'help') {
      stdout.write(`${helpText()}\n`);
      return 0;
    }
    const command = positionals[0];
    const normalized = ALIASES[command];
    if (!normalized) {
      throw new UsageError(`Unknown command: ${command}\nDid you mean: sdk ${suggestCommand(command)}`);
    }
    const { dir, positionals: rest } = resolveWorkdir(flags, positionals.slice(1), cwd);
    const id = rest[0];

    if (normalized === 'setup') {
      let rawTool = flags.tool || null;
      if (!rawTool) {
        const configured = selectedTools(readConfig(dir));
        if (configured.length) rawTool = configured.join(',');
        else {
          const detected = detectTools(dir);
          rawTool = detected.length ? detected.join(',') : 'claude';
        }
      }
      let tools;
      try {
        tools = parseTools(rawTool);
      } catch (error) {
        throw new UsageError(error.message);
      }
      const tool = tools[0];
      const { plan, hint } = planInit(dir, {
        tool,
        tools,
        areas: flags.areas ? parseAreas(flags.areas) : [],
        areasExplicit: Boolean(flags.areas),
        modules: parseModulePaths(flags['module-paths']),
        owner: flags.owner || detectOwner(dir),
        force: Boolean(flags.force),
      });
      const results = await applyPlan(plan, {
        force: Boolean(flags.force),
        dryRun: Boolean(flags['dry-run']),
        yes: Boolean(flags.yes),
        confirm:
          isTTY && !flags.yes
            ? async () => /^y(es)?$/i.test(await ask('Overwrite existing files? [y/N] '))
            : undefined,
      });
      const pending = ['AGENTS.md', 'scripts/commands.env', 'GOVERNANCE.md', path.join('.github', 'CODEOWNERS')]
        .map((rel) => (fs.existsSync(path.join(dir, rel)) ? fs.readFileSync(path.join(dir, rel), 'utf8') : ''))
        .join('\n');
      const steps = flags['dry-run']
        ? ''
        : [
            'Next:',
            /<(BUILD_CMD|TEST_CMD|LINT_CMD)>/.test(pending) ? 'Fill <BUILD_CMD>, <TEST_CMD>, and <LINT_CMD> if they are still placeholders.' : '',
            /<OWNER>|<OWNER_GITHUB>/.test(pending) ? 'Set <OWNER> in GOVERNANCE.md and specs-driven/config.yaml.' : '',
            hint,
            'In the agent chat, type /sdk',
            'bash scripts/sdk check',
          ]
            .filter(Boolean)
            .join('\n');
      const hookNote = installGitHooks(dir, { dryRun: Boolean(flags['dry-run']) });
      const listed = results.map((item) => `${item.action} ${item.path}${item.note ? ` (${item.note})` : ''}`).join('\n');
      emit(stdout, flags, { ok: true, tool, hint, hooks: hookNote, results }, `${listed}\n${hookNote}${steps ? `\n${steps}` : ''}`);
      if (!flags['dry-run']) {
        await runDoctor({
          tool,
          tools,
          stdout,
          stderr,
          isTTY,
          yes: Boolean(flags.yes),
          env: process.env,
          ask: isTTY && !flags.yes ? ask : undefined,
          dir,
        });
        if (tools.includes('codex') && isTTY && !flags.yes) {
          const answer = await ask('Link .codex/prompts into ~/.codex/prompts? [y/N] ');
          if (/^y(es)?$/i.test(answer)) {
            const linked = linkCodexPrompts(dir);
            stdout.write(linked.length ? `Linked ${linked.join(', ')}.\n` : 'Codex prompts were already linked.\n');
          }
        }
        if (isTTY && !flags.yes) {
          const answer = await ask('Apply the GitHub ruleset now? [y/N] ');
          if (/^y(es)?$/i.test(answer)) stdout.write(`${applyRuleset(dir)}\n`);
        }
        ensureReviewLabel(dir, tool, { isTTY, stdout });
      }
      return 0;
    }

    if (normalized === 'doctor') {
      const configured = readConfig(dir);
      let tools;
      try {
        tools = flags.tool ? parseTools(flags.tool) : selectedTools(configured);
      } catch (error) {
        throw new UsageError(error.message);
      }
      if (!tools.length) throw new UsageError('Missing --tool, or run sdk setup first.\nFix: sdk setup');
      return runDoctor({
        tool: tools[0],
        tools,
        stdout,
        stderr,
        isTTY,
        yes: Boolean(flags.yes),
        env: process.env,
        ask: isTTY && !flags.yes ? ask : undefined,
        dir,
      });
    }

    if (normalized === 'phase') {
      const phase = id || '';
      const file = path.join(dir, '.sdk', 'phase');
      if (phase === 'ask' || phase === 'tests') {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${phase}\n`);
        stdout.write(`phase ${phase}\n`);
        return 0;
      }
      if (fs.existsSync(file)) fs.rmSync(file);
      stdout.write('phase clear\n');
      return 0;
    }

    if (normalized === 'draft') {
      if (!id) throw new UsageError('Missing id.\nFix: sdk draft <id>');
      const opened = openDraft(dir, id);
      stdout.write(`${opened.message}\n`);
      return opened.ok ? 0 : 1;
    }

    if (normalized === 'status') {
      stdout.write(renderStatus(dir));
      return 0;
    }

    if (normalized === 'check') {
      if (flags.prune) {
        const script = path.join(dir, 'scripts', 'ci-gates.sh');
        if (!fs.existsSync(script)) {
          stdout.write('prune: scripts/ci-gates.sh missing\n');
          return 0;
        }
        const pruned = spawnSync('bash', [script, 'prune'], { cwd: dir, encoding: 'utf8' });
        stdout.write(pruned.stdout || '');
        if (pruned.stderr) stderr.write(pruned.stderr);
        return 0;
      }
      const result = evaluate(dir);
      const lines = [formatCheck(result)];
      let ok = result.ok;
      if (fs.existsSync(path.join(dir, 'specs-driven', 'config.yaml'))) {
        const payload = id
          ? { ok: true, results: [validateChange(dir, id, { trace: Boolean(flags.trace) })], specErrors: [] }
          : validateWorkspace(dir, { trace: Boolean(flags.trace) });
        if (id) payload.ok = payload.results[0].ok;
        for (const item of payload.results) {
          if (!item.ok) ok = false;
          for (const error of item.errors) lines.push(`FAIL ${item.id}: ${error}`);
        }
        for (const error of payload.specErrors) {
          ok = false;
          lines.push(`FAIL ${error}`);
        }
        if (!payload.ok) ok = false;
      }
      emit(stdout, flags, { ...result, ok }, lines.join('\n'));
      return ok ? 0 : 1;
    }

    if (normalized === 'change') {
      if (!id) throw new UsageError('Missing id. Example: specs-driven-kit change add-health --capability health');
      const created = createChange(dir, id, flags.capability || []);
      emit(stdout, flags, created, `created ${created.id}`);
      return 0;
    }

    if (normalized === 'validate') {
      const trace = Boolean(flags.trace);
      const payload = id
        ? { ok: true, results: [validateChange(dir, id, { trace })], specErrors: [] }
        : validateWorkspace(dir, { trace });
      if (id) payload.ok = payload.results[0].ok;
      if (flags.json) emit(stdout, flags, payload, '');
      else {
        const lines = [];
        for (const result of payload.results) {
          lines.push(`${result.id}: ${result.ok ? 'OK' : 'FAIL'}`);
          for (const error of result.errors) lines.push(`  - ${error}`);
          for (const warning of result.warnings) lines.push(`  ~ ${warning}`);
        }
        for (const error of payload.specErrors) lines.push(`- ${error}`);
        stdout.write(`${lines.join('\n')}\n`);
      }
      return payload.ok ? 0 : 1;
    }

    if (normalized === 'apply') {
      const target = id || onlyChange(dir);
      const result = applyChange(dir, target);
      emit(stdout, flags, result, [`apply ${target}`, ...result.warnings.map((warning) => `~ ${warning}`), `tasks: ${result.tasks}`].join('\n'));
      return 0;
    }

    if (normalized === 'archive') {
      const target = id || onlyChange(dir);
      const result = archiveChange(dir, target);
      emit(
        stdout,
        flags,
        { ok: true, archivedTo: path.relative(dir, result.archivedTo), specs: result.specs.map((file) => path.relative(dir, file)) },
        `archived ${path.relative(dir, result.archivedTo)}`,
      );
      return 0;
    }

    throw new UsageError(`Unknown command: ${command}\nDid you mean: sdk ${suggestCommand(command)}`);
  } catch (error) {
    if (argv.includes('--json') && error.report) {
      stdout.write(`${JSON.stringify({ ok: false, errors: error.report.errors }, null, 2)}\n`);
      return 1;
    }
    stderr.write(`${error.message}\n`);
    return error.code || 1;
  }
}
