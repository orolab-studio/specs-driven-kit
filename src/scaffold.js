import fs from 'node:fs';
import path from 'node:path';
import { readConfig, writeConfig } from './config.js';
import { AREA_SKILLS, AREAS, CORE_SKILLS, DEFAULT_MODULES, packageRoot } from './constants.js';
import { instructionRel, invocationHint, mcpRel, ruleRel, skillRoot, wrapInstruction, wrapRule } from './layout.js';

function readTemplate(rel) {
  return fs.readFileSync(path.join(packageRoot, 'templates', rel), 'utf8');
}

function newline(text) {
  return text.endsWith('\n') ? text : `${text}\n`;
}

export function parseAreas(value) {
  if (!value) return Object.keys(AREAS);
  const areas = String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  for (const area of areas) {
    if (!AREAS[area]) throw new Error(`Area không hỗ trợ: ${area}. Chọn web, backend, db, mobile.`);
  }
  return areas;
}

export function parseModulePaths(value, base = { ...DEFAULT_MODULES }) {
  const modules = { ...base };
  if (!value) return modules;
  for (const pair of String(value).split(',')) {
    const [key, rawPath] = pair.split('=').map((item) => item.trim());
    if (!key || !rawPath || !AREAS[key]) throw new Error(`--module-paths không hợp lệ: ${pair}`);
    if (!/^[A-Za-z0-9._/-]+$/.test(rawPath) || rawPath.startsWith('/')) {
      throw new Error(`Đường dẫn module không an toàn: ${rawPath}`);
    }
    modules[key] = rawPath;
  }
  return modules;
}

export function skillsFor(areas) {
  return [...new Set([...CORE_SKILLS, ...areas.flatMap((area) => AREA_SKILLS[area])])];
}

function pushFile(plan, dir, rel, content, extra = {}) {
  plan.push({
    rel: rel.split(path.sep).join('/'),
    dest: path.join(dir, rel),
    content: newline(content),
    always: Boolean(extra.always),
  });
}

export function planInit(dir, options) {
  const existing = readConfig(dir);
  if (existing?.tool && existing.tool !== options.tool && !options.force) {
    throw new Error(
      `Repo đang gắn ${existing.tool}. Xoá file tool cũ, rồi init --force --tool ${options.tool}.`,
    );
  }
  const areas = [...new Set([...(existing?.areas || []), ...options.areas])];
  const modules = { ...DEFAULT_MODULES, ...(existing?.modules || {}), ...options.modules };
  const raiseLevel = !existing || options.force;
  const level = raiseLevel ? Math.max(existing?.level || 0, options.level) : existing.level;
  const owner = options.owner || existing?.owner || '<OWNER>';
  const config = { level, tool: options.tool, owner, areas, modules };
  let note = '';
  if (existing && !options.force && options.level > existing.level) {
    note = `config.yaml giữ level ${existing.level}. Thêm --force để ghi level ${options.level}.`;
  }
  const plan = [];
  pushFile(plan, dir, instructionRel(options.tool), wrapInstruction(options.tool, readTemplate('instruction.md')));
  for (const area of areas) {
    pushFile(
      plan,
      dir,
      ruleRel(options.tool, area, modules),
      wrapRule(options.tool, area, modules[area], readTemplate(path.join('rules', AREAS[area].template))),
    );
  }
  for (const skill of skillsFor(areas)) {
    pushFile(
      plan,
      dir,
      path.join(skillRoot(options.tool), skill, 'SKILL.md'),
      readTemplate(path.join('skills', skill, 'SKILL.md')),
    );
  }
  pushFile(plan, dir, path.join('specs-driven', 'config.yaml'), writeConfig(config));
  pushFile(plan, dir, path.join('specs-driven', 'PLAYBOOK.md'), readTemplate('PLAYBOOK.md'));
  pushFile(plan, dir, path.join('specs-driven', 'specs', '.gitkeep'), '\n');
  pushFile(plan, dir, path.join('specs-driven', 'changes', 'archive', '.gitkeep'), '\n');
  pushFile(plan, dir, 'GOVERNANCE.md', fs.readFileSync(path.join(packageRoot, 'GOVERNANCE.md'), 'utf8'));
  if (level >= 2) {
    pushFile(plan, dir, path.join('.devcontainer', 'devcontainer.json'), readTemplate('devcontainer/devcontainer.json'));
    const mcp = mcpRel(options.tool);
    if (mcp) pushFile(plan, dir, mcp, readTemplate('mcp/mcp.json'));
  }
  if (level >= 3) {
    const prDefault = path.join('.github', 'PULL_REQUEST_TEMPLATE.md');
    const prRel = fs.existsSync(path.join(dir, prDefault))
      ? path.join('.github', 'PULL_REQUEST_TEMPLATE', 'specs-driven.md')
      : prDefault;
    pushFile(plan, dir, prRel, readTemplate('github/pull_request_template.md'));
  }
  return { plan, config, hint: invocationHint(options.tool), note };
}

export async function applyPlan(plan, { force = false, dryRun = false, yes = false, confirm }) {
  const existing = plan.filter((item) => fs.existsSync(item.dest) && !item.always);
  let overwrite = Boolean(force);
  if (existing.length && !force && !dryRun && !yes && confirm) overwrite = Boolean(await confirm(existing));
  const results = [];
  for (const item of plan) {
    const exists = fs.existsSync(item.dest);
    const writeOver = overwrite || item.always;
    if (dryRun) {
      results.push({ path: item.rel, action: exists ? (writeOver ? 'would-overwrite' : 'would-skip') : 'would-create' });
      continue;
    }
    if (exists && !writeOver) {
      results.push({ path: item.rel, action: 'skip' });
      continue;
    }
    fs.mkdirSync(path.dirname(item.dest), { recursive: true });
    fs.writeFileSync(item.dest, item.content);
    results.push({ path: item.rel, action: exists ? 'overwrite' : 'create' });
  }
  return results;
}
