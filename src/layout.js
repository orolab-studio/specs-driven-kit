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
  if (tool === 'claude') return '.claude/skills';
  if (tool === 'codex') return '.agents/skills';
  if (tool === 'kiro') return '.kiro/skills';
  return '.cursor/skills';
}

// The primary tool's skill folder holds the real skill files. Other tools link to it.
export function skillPath(tool, name, file = 'SKILL.md') {
  return [skillRoot(tool), name, file].filter(Boolean).join('/');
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
  if (tool === 'codex') return 'Codex prompts are in .codex/prompts. Codex loads ~/.codex/prompts, and setup can link them.';
  if (tool === 'kiro') return 'Kiro prompts: .kiro/prompts.';
  if (tool === 'cursor') return 'Cursor commands: .cursor/commands.';
  return 'Claude commands: .claude/commands.';
}

export function stripToBody(content) {
  let text = content.replace(/\r\n/g, '\n');
  if (text.startsWith('---\n')) {
    const end = text.indexOf('\n---\n', 3);
    if (end !== -1) text = text.slice(end + 5);
  }
  const markerLine = `${MARKER}\n`;
  if (text.startsWith(markerLine)) {
    text = text.slice(markerLine.length);
    text = text.replace(/<!-- specs-driven-kit:managed:end -->\n$/, '');
  }
  return text;
}

export function wrapInstruction(tool, body) {
  assertTool(tool);
  const text = body.replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
  const normalized = text.endsWith('\n') ? text : `${text}\n`;
  const marked = `${MARKER}\n${normalized}<!-- specs-driven-kit:managed:end -->\n`;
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
