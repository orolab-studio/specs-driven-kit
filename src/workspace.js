import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from './config.js';
import {
  DESIGN_HEADINGS,
  PLACEHOLDER,
  PROPOSAL_HEADINGS,
  SCREEN_LINES,
  WORKSPACE,
} from './constants.js';
import { mergeSpec, parseBlocks, parseDelta } from './delta.js';
import { writeFeatureMap } from './feature-map.js';
import { readApproval } from './github.js';

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function assertId(id, label = 'id') {
  if (!id || !ID_RE.test(id)) {
    throw new Error(`${label} must be kebab-case: ${id || '(empty)'}`);
  }
  return id;
}

export function changeDir(dir, id) {
  return path.join(dir, WORKSPACE, 'changes', id);
}

function template(name, vars) {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'changes', name);
  let text = fs.readFileSync(file, 'utf8');
  for (const [key, value] of Object.entries(vars)) text = text.replaceAll(`{{${key}}}`, value);
  return text.endsWith('\n') ? text : `${text}\n`;
}

function loadConfig(dir) {
  const config = readConfig(dir);
  if (!config) throw new Error('Not initialized. Run specs-driven-kit init in the repo.');
  return config;
}

function nonEmptyLines(text) {
  return text.split(/\r?\n/).filter((line) => line.trim() !== '').length;
}

function hasHeading(text, heading) {
  return text.split(/\r?\n/).some((line) => line.trim() === heading);
}

function placeholderErrors(text, label) {
  return (text.match(new RegExp(PLACEHOLDER, 'g')) || []).map((hit) => `${label} still has placeholder ${hit}`);
}

export function listDeltaFiles(dir, id) {
  const root = path.join(changeDir(dir, id), 'specs');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .map((capability) => ({ capability, file: path.join(root, capability, 'spec.md') }))
    .filter((item) => fs.existsSync(item.file) && fs.statSync(item.file).isFile())
    .sort((a, b) => a.capability.localeCompare(b.capability));
}

export function listChangeIds(dir) {
  const root = path.join(dir, WORKSPACE, 'changes');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((name) => name !== 'archive' && fs.existsSync(path.join(root, name, 'proposal.md')))
    .sort();
}

const TRIGGER = /\b(when|if|while|where|unless|after|before)\b/i;
const VAGUE = /\b(fast|nice|user-friendly|intuitive)\b/i;
const BOT_NAME = /^(agent|dependabot)$/i;

function normLogin(name) {
  return String(name || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
}

function requirementErrors(req, label, changeId) {
  const errors = [];
  const text = `${req.title}\n${req.body}`;
  if (!/\bshall\b/i.test(text)) errors.push(`${label}: ${req.id} missing "shall"`);
  if (!TRIGGER.test(text)) errors.push(`${label}: ${req.id} has no trigger (when/if/while/where)`);
  if (VAGUE.test(text)) errors.push(`${label}: ${req.id} uses an untestable word`);
  const acs = req.body.match(/\bAC-[A-Za-z0-9-]+\b/g) || [];
  if (acs.length === 0) errors.push(`${label}: ${req.id} missing AC-`);
  if (acs.length > 7) errors.push(`${label}: ${req.id} has ${acs.length} ACs; split the requirement [estimate]`);
  if (changeId) {
    const prefix = `ac-${changeId.toLowerCase()}-`;
    for (const ac of acs) {
      if (!ac.toLowerCase().startsWith(prefix)) {
        errors.push(`${label}: ${ac} must be namespaced as AC-${changeId}-...`);
      }
    }
  }
  errors.push(...placeholderErrors(text, `${label}: ${req.id}`));
  return errors;
}

function approvedBy(proposal) {
  const match = proposal.match(/^Approved-by:\s*(\S.*?)\s*$/m);
  return match ? match[1].trim() : '';
}

function isBotName(name) {
  return BOT_NAME.test(name) || /\[bot\]$/i.test(name);
}

function listedOwners(dir) {
  const names = new Set();
  const config = readConfig(dir);
  const add = (name) => {
    if (!name || PLACEHOLDER.test(name) || isBotName(name)) return;
    const login = normLogin(name);
    if (!login || isBotName(login)) return;
    names.add(login);
  };
  if (config) {
    add(config.owner);
    for (const name of config.owners || []) add(name);
  }
  const codeowners = path.join(dir, '.github', 'CODEOWNERS');
  if (fs.existsSync(codeowners)) {
    for (const match of fs.readFileSync(codeowners, 'utf8').matchAll(/@([A-Za-z0-9][A-Za-z0-9-]*)/g)) {
      add(match[1]);
    }
  }
  return names;
}

function firstField(text, key) {
  const match = text.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'));
  return match ? match[1].replace(/\s+/g, '') : '';
}

function hasFiles(folder) {
  if (!fs.existsSync(folder)) return false;
  return fs.readdirSync(folder, { withFileTypes: true }).some((entry) => (entry.isDirectory() ? hasFiles(path.join(folder, entry.name)) : true));
}

// A bug fix opened by `sdk fix` needs no plan-approved label; the PR review approves it.
// Same rule as guard.sh and ci-gates.sh: Kind: fix, Tier: tier-0, Risk: low, no spec delta, no tasks.
export function isFastFix(dir, id) {
  if (!id) return false;
  const folder = changeDir(dir, id);
  const file = path.join(folder, 'proposal.md');
  if (!fs.existsSync(file) || !fs.existsSync(path.join(folder, 'design.md'))) return false;
  const proposal = fs.readFileSync(file, 'utf8');
  if (firstField(proposal, 'Kind') !== 'fix' || firstField(proposal, 'Tier') !== 'tier-0' || firstField(proposal, 'Risk') !== 'low') return false;
  return !fs.existsSync(path.join(folder, 'tasks.md')) && !hasFiles(path.join(folder, 'specs'));
}

function approvalError(dir, proposal, id) {
  if (isFastFix(dir, id)) return '';
  const raw = approvedBy(proposal);
  const name = normLogin(raw);
  const owners = listedOwners(dir);
  if (name && (isBotName(raw) || isBotName(name))) return `Approved-by ${raw} is not a human owner`;
  if (name && owners.has(name)) return '';
  if (name && !owners.has(name)) {
    return `Approved-by ${raw} is not an owner in specs-driven/config.yaml or CODEOWNERS`;
  }
  const github = readApproval(dir);
  const actor = normLogin(github.actors?.['plan-approved'] || '');
  if (github.labels?.includes('plan-approved') && actor && !isBotName(actor) && owners.has(actor)) return '';
  const note = github.note || 'an owner adds the plan-approved label';
  return `${note}. Approved-by on the proposal is the local fallback`;
}

export function planApproval(dir, proposal, id) {
  const error = approvalError(dir, proposal, id);
  return { ok: !error, error };
}

function riskOf(proposal) {
  const match = proposal.match(/^Risk:\s*(\S+)\s*$/m);
  return match ? match[1] : '';
}

export function isTestFile(rel) {
  const norm = rel.split(path.sep).join('/');
  return (
    /(^|\/)(tests?|__tests__)(\/|$)/.test(norm) ||
    /\.(test|spec)\./.test(norm) ||
    /_test\./.test(norm) ||
    /Test\./.test(norm) ||
    /(^|\/)test_[^/]*\.py$/.test(norm)
  );
}

export function walkTestFiles(dir, found = [], root = dir) {
  if (!fs.existsSync(dir)) return found;
  for (const name of fs.readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules' || name === '.worktrees' || name === WORKSPACE) continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walkTestFiles(full, found, root);
    else if (isTestFile(path.relative(root, full))) found.push(full);
  }
  return found;
}

function titleLine(line) {
  return (
    /\b(it|test|describe|context|specify)\s*\(/.test(line) ||
    /\b(def|func)\s+test_/i.test(line) ||
    /\bfunc\s+Test/.test(line) ||
    /\bTEST(_F|_P)?\s*\(/.test(line)
  );
}

export function acInTestTitle(file, text, ac) {
  if (path.basename(file).includes(ac)) return true;
  return text.split(/\r?\n/).some((line) => line.includes(ac) && titleLine(line));
}

function knownReqIds(dir, capability) {
  const ids = new Set();
  const addFile = (file) => {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return;
    for (const req of parseBlocks(fs.readFileSync(file, 'utf8')).reqs) ids.add(req.id);
  };
  addFile(path.join(dir, WORKSPACE, 'specs', capability, 'spec.md'));
  const archive = path.join(dir, WORKSPACE, 'changes', 'archive');
  if (fs.existsSync(archive)) {
    for (const entry of fs.readdirSync(archive)) {
      addFile(path.join(archive, entry, 'specs', capability, 'spec.md'));
    }
  }
  return ids;
}

function untouchedTemplate(text) {
  return /<(OBSERVABLE_RESULT|TITLE|TRIGGER|RESPONSE|ONE_SENTENCE|PATH)>/.test(text);
}

function traceErrors(dir, id) {
  const errors = [];
  const seen = new Set();
  for (const deltaFile of listDeltaFiles(dir, id)) {
    const text = fs.readFileSync(deltaFile.file, 'utf8');
    if (untouchedTemplate(text)) continue;
    for (const ac of text.match(/\bAC-[A-Za-z0-9-]+\b/g) || []) seen.add(ac);
  }
  const files = walkTestFiles(dir);
  for (const ac of seen) {
    const hit = files.some((file) => acInTestTitle(file, fs.readFileSync(file, 'utf8'), ac));
    if (!hit) errors.push(`trace: ${ac} is not in a test name or describe`);
  }
  return errors;
}

// Every REQ id in the repo: merged specs, archived changes, and open changes.
function reqIds(dir, skip = '') {
  const ids = new Map();
  const walk = (folder) => {
    if (!fs.existsSync(folder)) return;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (skip && file === skip) continue;
        walk(file);
      } else if (entry.name.endsWith('.md')) {
        for (const match of fs.readFileSync(file, 'utf8').matchAll(/^### (REQ-[A-Za-z0-9-]+)/gm)) {
          if (!ids.has(match[1])) ids.set(match[1], path.relative(dir, file));
        }
      }
    }
  };
  walk(path.join(dir, WORKSPACE, 'specs'));
  walk(path.join(dir, WORKSPACE, 'changes'));
  return ids;
}

function nextReq(taken) {
  let n = 0;
  for (const id of taken.keys()) {
    const match = id.match(/^REQ-(\d+)$/);
    if (match) n = Math.max(n, Number(match[1]));
  }
  return `REQ-${String(n + 1).padStart(3, '0')}`;
}

export function createChange(dir, id, capabilities = []) {
  loadConfig(dir);
  assertId(id);
  for (const capability of capabilities) assertId(capability, 'capability');
  const folder = changeDir(dir, id);
  if (fs.existsSync(folder)) throw new Error(`Change already exists: ${id}`);
  const taken = reqIds(dir);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'proposal.md'), template('proposal.md', { ID: id }));
  fs.writeFileSync(path.join(folder, 'design.md'), template('design.md', { ID: id }));
  fs.writeFileSync(path.join(folder, 'tasks.md'), template('tasks.md', { ID: id }));
  for (const capability of capabilities) {
    const spec = path.join(folder, 'specs', capability, 'spec.md');
    fs.mkdirSync(path.dirname(spec), { recursive: true });
    const req = nextReq(taken);
    taken.set(req, spec);
    fs.writeFileSync(spec, template('delta.md', { CAPABILITY: capability, ID: id }).replace('### REQ-001 ', `### ${req} `));
  }
  return { id, capabilities };
}

function tierOf(proposal) {
  const match = proposal.match(/^Tier:\s*(tier-0|quick|full)\s*$/m);
  return match ? match[1] : '';
}

export function validateChange(dir, id, options = {}) {
  loadConfig(dir);
  assertId(id);
  const folder = changeDir(dir, id);
  if (!fs.existsSync(folder)) throw new Error(`Change not found: ${id}`);
  const errors = [];
  const warnings = [];
  const read = (name) => {
    const file = path.join(folder, name);
    if (!fs.existsSync(file)) {
      errors.push(`missing ${name}`);
      return '';
    }
    return fs.readFileSync(file, 'utf8');
  };
  const proposal = read('proposal.md');
  const design = read('design.md');
  const tier = tierOf(proposal);
  if (proposal) {
    for (const heading of PROPOSAL_HEADINGS) {
      if (!hasHeading(proposal, heading)) errors.push(`proposal.md missing ${heading}`);
    }
    if (!tier) errors.push('proposal.md missing Tier: tier-0, quick, or full');
    const risk = riskOf(proposal);
    if (risk && !['low', 'med', 'high'].includes(risk)) errors.push('proposal.md Risk must be low, med, or high');
    errors.push(...placeholderErrors(proposal, 'proposal.md'));
  }
  if (design) {
    for (const heading of DESIGN_HEADINGS) {
      if (!hasHeading(design, heading)) errors.push(`design.md missing ${heading}`);
    }
    errors.push(...placeholderErrors(design, 'design.md'));
  }
  if (proposal && design) {
    const lines = nonEmptyLines(proposal) + nonEmptyLines(design);
    if (lines > SCREEN_LINES) {
      errors.push(`proposal+design is ${lines} non-empty lines; limit is ${SCREEN_LINES} [estimate]`);
    }
  }
  if (tier !== 'tier-0') {
    const tasks = read('tasks.md');
    if (tasks && !/^- \[[ xX]\] /m.test(tasks)) errors.push('tasks.md missing a `- [ ]` checklist');
    if (tasks) errors.push(...placeholderErrors(tasks, 'tasks.md'));
  }

  const elsewhere = reqIds(dir, folder);
  for (const deltaFile of listDeltaFiles(dir, id)) {
    const parsed = parseDelta(fs.readFileSync(deltaFile.file, 'utf8'));
    for (const error of parsed.errors) errors.push(`${deltaFile.capability}: ${error}`);
    for (const req of parsed.added) {
      const where = elsewhere.get(req.id);
      if (where) errors.push(`${deltaFile.capability}: ADDED ${req.id} is already used in ${where}. Fix: use the next free id`);
    }
    if (parsed.added.length + parsed.modified.length + parsed.removed.length === 0) {
      errors.push(`${deltaFile.capability}: delta has no requirements`);
    }
    const known = knownReqIds(dir, deltaFile.capability);
    for (const req of parsed.added) {
      if (known.has(req.id)) {
        errors.push(`${deltaFile.capability}: ADDED ${req.id} already exists in the spec`);
      }
    }
    for (const req of [...parsed.added, ...parsed.modified]) {
      errors.push(...requirementErrors(req, deltaFile.capability, id));
    }
    const risk = riskOf(proposal);
    if (risk === 'med' || risk === 'high') {
      for (const req of parsed.added) {
        if (!/^Flag:\s*(none|[A-Za-z0-9_-]+)\s*$/m.test(req.body)) {
          errors.push(`${deltaFile.capability}: ${req.id} needs Flag: <name> or Flag: none`);
        }
      }
    }
  }

  if (options.forApply) {
    const approval = approvalError(dir, proposal, id);
    if (approval) errors.push(`${approval}\nFix: an owner adds the plan-approved label`);
  }
  if (options.trace) errors.push(...traceErrors(dir, id));
  return { id, ok: errors.length === 0, errors, warnings, tier };
}

export function validateWorkspace(dir, options = {}) {
  loadConfig(dir);
  const results = listChangeIds(dir).map((id) => validateChange(dir, id, options));
  const specErrors = [];
  const specRoot = path.join(dir, WORKSPACE, 'specs');
  if (fs.existsSync(specRoot)) {
    for (const capability of fs.readdirSync(specRoot)) {
      const spec = path.join(specRoot, capability, 'spec.md');
      if (!fs.existsSync(spec) || !fs.statSync(spec).isFile()) continue;
      const text = fs.readFileSync(spec, 'utf8');
      if (/^## (ADDED|MODIFIED|REMOVED)\b/m.test(text)) {
        specErrors.push(`${capability}: current spec must not contain a delta`);
      }
      for (const req of parseBlocks(text).reqs) specErrors.push(...requirementErrors(req, capability));
    }
  }
  return {
    ok: results.every((item) => item.ok) && specErrors.length === 0,
    results,
    specErrors,
  };
}

export function applyChange(dir, id) {
  const report = validateChange(dir, id, { forApply: true });
  if (!report.ok) {
    const error = new Error(report.errors.join('\n'));
    error.report = report;
    throw error;
  }
  return { id, warnings: report.warnings, tasks: path.join(changeDir(dir, id), 'tasks.md') };
}

export function archiveChange(dir, id, today = new Date()) {
  if (!listedOwners(dir).size) {
    throw new Error('owner not set. Fix: set owner: <github-login> in specs-driven/config.yaml, then run archive again');
  }
  const tasksPath = path.join(changeDir(dir, id), 'tasks.md');
  if (fs.existsSync(tasksPath) && /^- \[ \] /m.test(fs.readFileSync(tasksPath, 'utf8'))) {
    throw new Error('tasks.md has unchecked tasks');
  }
  const report = validateChange(dir, id, { forApply: true });
  if (!report.ok) {
    const error = new Error(report.errors.join('\n'));
    error.report = report;
    throw error;
  }
  const merges = [];
  for (const deltaFile of listDeltaFiles(dir, id)) {
    const delta = parseDelta(fs.readFileSync(deltaFile.file, 'utf8'));
    const target = path.join(dir, WORKSPACE, 'specs', deltaFile.capability, 'spec.md');
    const base = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null;
    const merged = mergeSpec(deltaFile.capability, base, delta);
    if (merged.errors.length) throw new Error(merged.errors.join('\n'));
    merges.push({ target, markdown: merged.markdown });
  }
  const dest = path.join(dir, WORKSPACE, 'changes', 'archive', `${today.toISOString().slice(0, 10)}-${id}`);
  if (fs.existsSync(dest)) throw new Error(`Archive already exists: ${path.basename(dest)}`);
  for (const merge of merges) {
    fs.mkdirSync(path.dirname(merge.target), { recursive: true });
    fs.writeFileSync(merge.target, merge.markdown);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(changeDir(dir, id), dest);
  writeFeatureMap(dir);
  return { archivedTo: dest, specs: merges.map((merge) => merge.target) };
}
