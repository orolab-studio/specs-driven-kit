import path from 'node:path';
import { AREAS, MARKER } from './constants.js';

export function assertTool(tool) {
  if (!['claude', 'codex', 'kiro', 'cursor'].includes(tool)) {
    throw new Error(`Unsupported tool: ${tool}. Choose claude, codex, kiro, or cursor.`);
  }
  return tool;
}

export function parseTools(value) {
  const tools = [...new Set(String(value || '').split(',').map((item) => item.trim()).filter(Boolean))];
  if (!tools.length) throw new Error('Missing --tool claude|codex|kiro|cursor');
  for (const tool of tools) assertTool(tool);
  return tools;
}

export function claudePointer() {
  return `${MARKER}\n@AGENTS.md\n`;
}

export function kiroPointer() {
  return `---\ninclusion: always\n---\n${MARKER}\nRead AGENTS.md. Do not copy it.\n`;
}

export function instructionRel(tool) {
  assertTool(tool);
  if (tool === 'claude') return 'CLAUDE.md';
  if (tool === 'kiro') return path.join('.kiro', 'steering', 'product.md');
  return 'AGENTS.md';
}

export function skillRoot(tool) {
  assertTool(tool);
  if (tool === 'claude') return path.join('.claude', 'skills');
  if (tool === 'codex') return path.join('.agents', 'skills');
  if (tool === 'kiro') return path.join('.kiro', 'skills');
  return path.join('.cursor', 'skills');
}

export function ruleRel(tool, area, modules) {
  assertTool(tool);
  const file = AREAS[area].file;
  if (tool === 'claude') return path.join('.claude', 'rules', `${file}.md`);
  if (tool === 'cursor') return path.join('.cursor', 'rules', `${file}.mdc`);
  if (tool === 'kiro') return path.join('.kiro', 'steering', `${file}.md`);
  return path.join(modules[area], 'AGENTS.md');
}

export function mcpRel(tool) {
  assertTool(tool);
  if (tool === 'claude') return '.mcp.json';
  if (tool === 'kiro') return path.join('.kiro', 'settings', 'mcp.json');
  if (tool === 'cursor') return path.join('.cursor', 'mcp.json');
  return null;
}

export function invocationHint(tool) {
  assertTool(tool);
  if (tool === 'codex') return 'Codex prompts are in .codex/prompts. If they do not load, copy them to ~/.codex/prompts. Then type /sdk.';
  if (tool === 'kiro') return 'Kiro: .kiro/prompts (steering note .kiro/steering/sdk.md). Type /sdk.';
  if (tool === 'cursor') return 'Cursor: /sdk';
  return 'Claude Code: /sdk';
}

export function stripToBody(content) {
  let text = content.replace(/\r\n/g, '\n');
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---\n', 3);
    if (end !== -1) text = text.slice(end + 5);
  }
  const markerLine = `${MARKER}\n`;
  if (text.startsWith(markerLine)) text = text.slice(markerLine.length);
  return text;
}

export function wrapInstruction(tool, body) {
  assertTool(tool);
  const text = body.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
  const normalized = text.endsWith('\n') ? text : `${text}\n`;
  const marked = `${MARKER}\n${normalized}`;
  if (tool === 'kiro') {
    return `---\ninclusion: always\n---\n${marked}`;
  }
  return marked;
}

export function wrapRule(tool, area, modulePath, body) {
  assertTool(tool);
  const text = body.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
  const core = text.startsWith(`${MARKER}\n`) ? text : `${MARKER}\n${text}`;
  const normalized = core.endsWith('\n') ? core : `${core}\n`;
  if (tool === 'claude') {
    return `---\npaths:\n  - "${modulePath}/**"\n---\n${normalized}`;
  }
  if (tool === 'cursor') {
    return `---\ndescription: ${AREAS[area].file} rules\nglobs: ${modulePath}/**\nalwaysApply: false\n---\n${normalized}`;
  }
  if (tool === 'kiro') {
    return `---\ninclusion: fileMatch\nfileMatchPattern: "${modulePath}/**"\n---\n${normalized}`;
  }
  return normalized;
}
