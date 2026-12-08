import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from './config.js';
import { DEFAULT_MODULES, MARKER, WORKSPACE } from './constants.js';
import { instructionRel, mcpRel, ruleRel, skillRoot } from './layout.js';

const SECRET = /AKIA[0-9A-Z]{16}|BEGIN (?:RSA |OPENSSH )?PRIVATE KEY|postgres:\/\/[^:]+:[^@]+@/i;

function exists(dir, rel) {
  return fs.existsSync(path.join(dir, rel));
}

function read(dir, rel) {
  const file = path.join(dir, rel);
  if (!fs.existsSync(file)) return '';
  return fs.readFileSync(file, 'utf8');
}

function item(level, id, ok, rel, detail) {
  return { level, id, ok, path: rel || '', detail: detail || '' };
}

export function evaluate(dir, barOverride) {
  const config = readConfig(dir);
  const items = [];
  if (!config) {
    items.push(item(1, 'config', false, `${WORKSPACE}/config.yaml`, 'chưa init'));
    return { ok: false, level: 0, bar: barOverride || 1, tool: null, items };
  }
  const bar = barOverride || config.level || 1;
  const tool = config.tool;
  const instruction = instructionRel(tool);
  const instructionText = read(dir, instruction);
  items.push(item(1, 'instruction', instructionText.includes(MARKER), instruction));

  const areas = config.areas?.length ? config.areas : [];
  if (areas.length === 0) items.push(item(1, 'rules', false, '', 'config không có areas'));
  for (const area of areas) {
    const rel = ruleRel(tool, area, { ...DEFAULT_MODULES, ...(config.modules || {}) });
    const text = read(dir, rel);
    items.push(
      item(1, `rule:${area}`, text.includes(MARKER) && text.includes('Lỗi cần chặn'), rel),
    );
  }

  const changeSkill = path.join(skillRoot(tool), 'spec-change', 'SKILL.md');
  const tests = path.join(skillRoot(tool), 'write-tests', 'SKILL.md');
  items.push(item(1, 'skill:spec-change', read(dir, changeSkill).includes('name: spec-change'), changeSkill));
  items.push(item(1, 'skill:write-tests', read(dir, tests).includes('name: write-tests'), tests));
  items.push(item(1, 'playbook', exists(dir, path.join(WORKSPACE, 'PLAYBOOK.md')), `${WORKSPACE}/PLAYBOOK.md`));
  const governance = read(dir, 'GOVERNANCE.md');
  items.push(
    item(
      1,
      'governance',
      governance.includes('Đúng một agent') && governance.includes('DATA'),
      'GOVERNANCE.md',
    ),
  );
  items.push(item(1, 'workspace', exists(dir, path.join(WORKSPACE, 'changes')), `${WORKSPACE}/changes`));

  const managedInstructions = [
    ['claude', 'CLAUDE.md'],
    ['agents', 'AGENTS.md'],
    ['kiro', path.join('.kiro', 'steering', 'product.md')],
  ].filter(([, rel]) => read(dir, rel).includes(MARKER));
  const expected = tool === 'kiro' ? 'kiro' : tool === 'claude' ? 'claude' : 'agents';
  const extra = managedInstructions.filter(([name]) => name !== expected);
  items.push(
    item(
      1,
      'one-agent',
      managedInstructions.length === 1 && extra.length === 0,
      managedInstructions.map(([, rel]) => rel).join(', '),
      extra.length ? 'còn file hướng dẫn của tool khác' : '',
    ),
  );

  const devcontainer = read(dir, path.join('.devcontainer', 'devcontainer.json'));
  items.push(item(2, 'devcontainer', devcontainer.includes('<CI_IMAGE>'), '.devcontainer/devcontainer.json'));
  const mcp = mcpRel(tool);
  if (mcp) {
    items.push(item(2, 'mcp', exists(dir, mcp) && read(dir, mcp).includes('mcpServers'), mcp));
  } else {
    const policy = read(dir, path.join(WORKSPACE, 'PLAYBOOK.md'));
    items.push(item(2, 'mcp', policy.includes('codex mcp'), `${WORKSPACE}/PLAYBOOK.md`));
  }
  const secretBlob = [devcontainer, mcp ? read(dir, mcp) : ''].join('\n');
  items.push(item(2, 'secrets', !SECRET.test(secretBlob), '', SECRET.test(secretBlob) ? 'thấy pattern secret' : ''));

  const pr =
    exists(dir, path.join('.github', 'PULL_REQUEST_TEMPLATE.md')) ||
    exists(dir, path.join('.github', 'PULL_REQUEST_TEMPLATE', 'specs-driven.md'));
  items.push(item(3, 'pr-template', pr, '.github/PULL_REQUEST_TEMPLATE.md'));

  const relevant = items.filter((entry) => entry.level <= bar);
  const ok = relevant.every((entry) => entry.ok);
  let achieved = 0;
  for (const level of [1, 2, 3]) {
    if (items.filter((entry) => entry.level <= level).every((entry) => entry.ok)) achieved = level;
  }
  return { ok, level: achieved, bar, tool, items };
}
