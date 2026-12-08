import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin, stdout as processStdout } from 'node:process';
import { UsageError, parseArgs } from './args.js';
import { evaluate } from './check.js';
import { TOOLS, packageRoot } from './constants.js';
import { assertTool } from './layout.js';
import { applyPlan, parseAreas, parseModulePaths, planInit } from './scaffold.js';
import { applyChange, archiveChange, createChange, validateChange, validateWorkspace } from './workspace.js';

function helpText() {
  return `specs-driven-kit

  init [dir] --tool <claude|codex|kiro|cursor> [--areas web,backend,db,mobile] [--level 1|2|3] [--yes] [--force] [--dry-run]
  change <id> [--capability <name>]
  validate [id]
  apply <id>
  archive <id>
  check [--level 1|2|3]

Mặc định: mọi area, level 1. Không ghi đè file có sẵn nếu thiếu --force.
Đúng một agent mỗi repo.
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

function parseLevel(value, fallback) {
  if (value === undefined) return fallback;
  const level = Number(value);
  if (![1, 2, 3].includes(level)) throw new UsageError('--level phải là 1, 2 hoặc 3');
  return level;
}

async function ask(question) {
  const rl = readline.createInterface({ input: stdin, output: processStdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

function formatCheck(result) {
  const lines = result.items.map((entry) => `${entry.ok ? 'PASS' : 'MISS'} L${entry.level} ${entry.id} ${entry.path}`.trim());
  lines.push(`RESULT level=${result.level} bar=${result.bar} ok=${result.ok}`);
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
      let tool = flags.tool || null;
      if (tool && !TOOLS.includes(tool)) throw new UsageError('--tool phải là claude, codex, kiro hoặc cursor');
      if (!tool && isTTY && !flags.yes) tool = await ask('Tool (claude, codex, kiro, cursor): ');
      if (!tool) throw new UsageError('Thiếu --tool claude|codex|kiro|cursor');
      assertTool(tool);
      const { plan, hint, note } = planInit(dir, {
        tool,
        areas: parseAreas(flags.areas),
        level: parseLevel(flags.level, 1),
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
            ? async () => /^y(es)?$/i.test(await ask('Ghi đè file đã có? [y/N] '))
            : undefined,
      });
      const steps = flags['dry-run']
        ? ''
        : [
            'Bước tiếp:',
            '1. Sửa file hướng dẫn: thay <BUILD_CMD>, <TEST_CMD>, <LINT_CMD>. Xoá Examples không dùng.',
            '2. Gán <OWNER> trong GOVERNANCE.md và specs-driven/config.yaml.',
            `3. ${hint}`,
            '4. specs-driven-kit change <id> --capability <name>',
          ].join('\n');
      const listed = results.map((item) => `${item.action} ${item.path}`).join('\n');
      emit(stdout, flags, { ok: true, tool, hint, note, results }, `${listed}${note ? `\n${note}` : ''}${steps ? `\n${steps}` : ''}`);
      return 0;
    }

    if (command === 'check') {
      const result = evaluate(dir, flags.level ? parseLevel(flags.level) : undefined);
      emit(stdout, flags, result, formatCheck(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'change') {
      if (!id) throw new UsageError('Thiếu id. Ví dụ: specs-driven-kit change add-health --capability health');
      const created = createChange(dir, id, flags.capability || []);
      emit(stdout, flags, created, `created ${created.id}`);
      return 0;
    }

    if (command === 'validate') {
      const payload = id
        ? { ok: true, results: [validateChange(dir, id)], specErrors: [] }
        : validateWorkspace(dir);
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
      if (!id) throw new UsageError('Thiếu id');
      const result = applyChange(dir, id);
      emit(stdout, flags, result, [`apply ${id}`, ...result.warnings.map((warning) => `~ ${warning}`), `tasks: ${result.tasks}`].join('\n'));
      return 0;
    }

    if (command === 'archive') {
      if (!id) throw new UsageError('Thiếu id');
      const result = archiveChange(dir, id);
      emit(
        stdout,
        flags,
        { ok: true, archivedTo: path.relative(dir, result.archivedTo), specs: result.specs.map((file) => path.relative(dir, file)) },
        `archived ${path.relative(dir, result.archivedTo)}`,
      );
      return 0;
    }

    throw new UsageError(`Lệnh không hỗ trợ: ${command}\n${helpText()}`);
  } catch (error) {
    if (argv.includes('--json') && error.report) {
      stdout.write(`${JSON.stringify({ ok: false, errors: error.report.errors }, null, 2)}\n`);
      return 1;
    }
    stderr.write(`${error.message}\n`);
    return error.code || 1;
  }
}
