import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE } from './constants.js';
import { planApproval } from './workspace.js';

function read(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function riskOf(proposal) {
  const match = proposal.match(/^Risk:\s*(low|med|high)\s*$/m);
  return match ? match[1] : 'low';
}

export function changeStage(dir, id) {
  const folder = path.join(dir, WORKSPACE, 'changes', id);
  const proposal = read(path.join(folder, 'proposal.md'));
  const tasks = read(path.join(folder, 'tasks.md'));
  const approval = planApproval(dir, proposal);
  const open = (tasks.match(/^- \[ \] /gm) || []).length;
  const done = (tasks.match(/^- \[[xX]\] /gm) || []).length;
  let stage = 'proposed';
  if (!approval.ok) stage = 'waiting';
  else if (open > 0) stage = 'coding';
  else if (done > 0 || open === 0) stage = 'ready';
  return { id, stage, risk: riskOf(proposal), open, done, approval };
}

function nextLine(dir, stages) {
  const waiting = stages.find((item) => item.stage === 'waiting');
  if (waiting) return `→ next: an owner adds the plan-approved label on ${waiting.id}`;
  if (read(path.join(dir, '.sdk', 'phase')).trim() === 'tests') return '→ next: an owner adds tests-approved';
  const coding = stages.find((item) => item.stage === 'coding');
  if (coding) return `→ next: /sdk:code ${coding.id}`;
  const ready = stages.find((item) => item.stage === 'ready');
  if (ready) return `→ next: /sdk:check ${ready.id}`;
  return '→ next: /sdk:new <id>';
}

export function renderStatus(dir) {
  const root = path.join(dir, WORKSPACE, 'changes');
  if (!fs.existsSync(root)) return 'no open change\n→ next: /sdk:new <id>\n';
  const ids = fs
    .readdirSync(root)
    .filter((name) => name !== 'archive' && fs.existsSync(path.join(root, name, 'proposal.md')))
    .sort();
  if (ids.length === 0) return 'no open change\n→ next: /sdk:new <id>\n';
  const stages = ids.map((id) => changeStage(dir, id));
  const lines = stages.map((item) => `${item.id}  stage=${item.stage}  risk=${item.risk}  tasks=${item.done}/${item.done + item.open}`);
  lines.push(nextLine(dir, stages));
  return `${lines.join('\n')}\n`;
}
