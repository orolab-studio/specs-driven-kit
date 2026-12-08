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
import { applyPlan, installGitHooks, parseAreas, parseModulePaths, planInit } from './scaffold.js';
import { applyChange, archiveChange, createChange, listChangeIds, validateChange, validateWorkspace } from './workspace.js';

function helpText() {
  return `specs-driven-kit

  init [dir] --tool <claude|codex|kiro|cursor>[,...] [--areas web,backend,db,mobile] [--yes] [--force] [--dry-run]
  change <id> [--capability <name>]
  validate [id] [--trace]
  apply [id]
  archive [id]
  check
  doctor

init installs L1–L8. Existing files are kept unless you pass --force.
One primary agent. Additional tools are allowed: --tool claude,codex.
`;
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
  const lines = result.items.map((entry) => `${entry.ok ? 'PASS' : 'MISS'} ${entry.id} ${entry.path}`.trim());
  const missing = result.items.filter((entry) => !entry.ok).length;
  lines.push(`RESULT missing=${missing}`);
  return lines.join('\n');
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
    if (flags.help || positionals.length === 0) {
      stdout.write(helpText());
      return 0;
    }
    const command = positionals[0];
    const { dir, positionals: rest } = resolveWorkdir(flags, positionals.slice(1), cwd);
    const id = rest[0];

    if (command === 'init') {
      let rawTool = flags.tool || null;
      if (!rawTool && isTTY && !flags.yes) rawTool = await ask('Tool (claude, codex, kiro, cursor). Comma list allowed: ');
      if (!rawTool) throw new UsageError('Missing --tool claude|codex|kiro|cursor');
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
        areas: parseAreas(flags.areas),
        modules: parseModulePaths(flags['module-paths']),
        owner: flags.owner,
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
      const steps = flags['dry-run']
        ? ''
        : [
            'Next:',
            '1. Fill <BUILD_CMD>, <TEST_CMD>, and <LINT_CMD> in the instruction file. Delete unused Examples.',
            '2. Set <OWNER> in GOVERNANCE.md and specs-driven/config.yaml.',
            `3. ${hint}`,
            '4. specs-driven-kit change <id> --capability <name>',
            '5. Worktree: bash scripts/worktree-new.sh <branch>',
          ].join('\n');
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
        });
      }
      return 0;
    }

    if (command === 'doctor') {
      const configured = readConfig(dir);
      let tools;
      try {
        tools = flags.tool ? parseTools(flags.tool) : selectedTools(configured);
      } catch (error) {
        throw new UsageError(error.message);
      }
      if (!tools.length) throw new UsageError('Missing --tool, or run init first.');
      return runDoctor({
        tool: tools[0],
        tools,
        stdout,
        stderr,
        isTTY,
        yes: Boolean(flags.yes),
        env: process.env,
        ask: isTTY && !flags.yes ? ask : undefined,
      });
    }

    if (command === 'check') {
      const result = evaluate(dir);
      emit(stdout, flags, result, formatCheck(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'change') {
      if (!id) throw new UsageError('Missing id. Example: specs-driven-kit change add-health --capability health');
      const created = createChange(dir, id, flags.capability || []);
      emit(stdout, flags, created, `created ${created.id}`);
      return 0;
    }

    if (command === 'validate') {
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

    if (command === 'apply') {
      const target = id || onlyChange(dir);
      const result = applyChange(dir, target);
      emit(stdout, flags, result, [`apply ${target}`, ...result.warnings.map((warning) => `~ ${warning}`), `tasks: ${result.tasks}`].join('\n'));
      return 0;
    }

    if (command === 'archive') {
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

    throw new UsageError(`Unknown command: ${command}\n${helpText()}`);
  } catch (error) {
    if (argv.includes('--json') && error.report) {
      stdout.write(`${JSON.stringify({ ok: false, errors: error.report.errors }, null, 2)}\n`);
      return 1;
    }
    stderr.write(`${error.message}\n`);
    return error.code || 1;
  }
}
