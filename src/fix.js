import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE } from './constants.js';
import { parseBlocks, parseDelta } from './delta.js';
import { assertId, changeDir, isTestFile, walkTestFiles } from './workspace.js';

const MAX_LINES = 3;
// Kit and agent files in the git diff (an uncommitted setup) are not the broken path of a bug.
const KIT_FILE = /^(?:\.claude|\.cursor|\.kiro|\.codex|\.agents|\.github|\.githooks|\.devcontainer|scripts|skills)\/|^(?:AGENTS|CLAUDE|GEMINI|REVIEW|GOVERNANCE)\.md$|^(?:lefthook\.yml|\.mcp\.json|\.gitattributes|\.gitleaks\.toml)$/;
const STOP = new Set(
  'the and for with that this from into when then than not but are was were has have had its does did doesn wont cant after before while where which what who how why bug bugs fix fixes fixed error issue wrong broken fails failing fail crash crashes should shall must can will just only also all any some more most very'.split(' '),
);

function read(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

function git(dir, args) {
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.split('\n').map((line) => line.trim()).filter(Boolean) : null;
}

function normPath(file) {
  return file.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

// Accents off so "thanh toán" and "thanh toan" match; đ is not a combining mark.
function fold(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

function words(text) {
  const out = [];
  for (const raw of fold(text).match(/[a-z0-9]+/g) || []) {
    const word = raw.length > 3 && raw.endsWith('s') ? raw.slice(0, -1) : raw;
    if (word.length >= 3 && !STOP.has(word) && !/^\d+$/.test(word)) out.push(word);
  }
  return out;
}

export function slugFor(description) {
  const plain = (fold(description).match(/[a-z0-9]+/g) || []).filter((word) => word.length >= 3 && !STOP.has(word) && !/^\d+$/.test(word));
  const slug = [...new Set(plain)].slice(0, 5).join('-').slice(0, 40).replace(/-+$/, '');
  return `fix-${slug || 'bug'}`;
}

const FRAME = /^\s*(at\s|File "|Traceback|goroutine\s|#\d+\s|\.\.\.\s|[\w./\\@-]+\.[A-Za-z0-9]{1,5}:\d+)/;

// A pasted bug report: the prose lines (and the error line) are the summary; stack frames are not.
export function splitReport(text) {
  const lines = String(text || '').split(/\r?\n/);
  const prose = lines.filter((line) => line.trim() && !FRAME.test(line));
  return { summary: prose.join(' ') || lines.join(' '), frames: lines.filter((line) => FRAME.test(line)) };
}

// File paths in a stack trace or the text, kept only when they exist in the repo (absolute paths from a container are matched by suffix).
export function pathsInText(dir, text) {
  const found = [];
  const root = fs.realpathSync(dir);
  for (const match of String(text || '').matchAll(/(?:file:\/\/)?([A-Za-z]:)?([\w./\\@-]*[\w-]\.[A-Za-z0-9]{1,5})(?=[:",)\s]|$)/g)) {
    const raw = match[2].replace(/\\/g, '/');
    if (!raw.includes('/') && !raw.includes('.')) continue;
    if (/(^|\/)node_modules\//.test(raw) || raw.startsWith('node:')) continue;
    let rel = '';
    if (path.isAbsolute(raw) && raw.startsWith(`${root}/`)) rel = raw.slice(root.length + 1);
    else {
      const parts = raw.replace(/^\/+/, '').split('/');
      for (let i = 0; i < parts.length && !rel; i += 1) {
        const candidate = parts.slice(i).join('/');
        if (candidate && fs.existsSync(path.join(dir, candidate)) && fs.statSync(path.join(dir, candidate)).isFile()) rel = candidate;
      }
    }
    if (rel && !rel.startsWith(`${WORKSPACE}/`) && !found.includes(rel)) found.push(rel);
    if (found.length >= 8) break;
  }
  return found;
}

function oneLine(text) {
  return text.replace(/\s+/g, ' ').trim().replace(/<([A-Z][A-Z0-9_]*)>/g, '$1');
}

function matchesPath(file, listed) {
  const item = normPath(listed);
  return Boolean(item) && (file === item || file.startsWith(`${item}/`));
}

function changedFiles(dir) {
  const found = new Set();
  const add = (lines) => (lines || []).forEach((line) => found.add(normPath(line)));
  const head = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])?.[0];
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'origin/develop', 'main', 'master', 'develop']) {
    if (ref === head) continue;
    const lines = git(dir, ['diff', '--name-only', `${ref}...HEAD`]);
    if (lines) {
      add(lines);
      break;
    }
  }
  add(git(dir, ['diff', '--name-only', 'HEAD']));
  add(git(dir, ['ls-files', '--others', '--exclude-standard']));
  return [...found].filter((file) => file && !file.startsWith(`${WORKSPACE}/`) && !file.startsWith('.sdk/'));
}

function currentReqs(dir) {
  const reqs = new Map();
  const root = path.join(dir, WORKSPACE, 'specs');
  if (!fs.existsSync(root)) return reqs;
  for (const capability of fs.readdirSync(root).sort()) {
    const file = path.join(root, capability, 'spec.md');
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
    for (const req of parseBlocks(read(file)).reqs) {
      reqs.set(`${capability}/${req.id}`, {
        key: `${capability}/${req.id}`,
        capability,
        id: req.id,
        title: req.title,
        body: req.body,
        acs: new Set(req.body.match(/\bAC-[A-Za-z0-9-]+\b/g) || []),
      });
    }
  }
  return reqs;
}

function designFiles(text) {
  const out = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^## /.test(line)) inside = line.trim() === '## Files';
    else if (inside) for (const match of line.matchAll(/`([^`\s]+)`/g)) if (!/^</.test(match[1])) out.push(normPath(match[1]));
  }
  return out;
}

// Every change, open or archived, with the files its design lists and the requirements its delta added or modified.
function changeRecords(dir) {
  const root = path.join(dir, WORKSPACE, 'changes');
  const folders = [];
  if (fs.existsSync(root)) {
    for (const name of fs.readdirSync(root)) {
      if (name === 'archive') continue;
      folders.push({ id: name, folder: path.join(root, name) });
    }
    const archive = path.join(root, 'archive');
    if (fs.existsSync(archive)) {
      for (const name of fs.readdirSync(archive)) folders.push({ id: name.replace(/^\d{4}-\d{2}-\d{2}-/, ''), folder: path.join(archive, name) });
    }
  }
  return folders.map(({ id, folder }) => {
    const reqs = [];
    const specs = path.join(folder, 'specs');
    if (fs.existsSync(specs)) {
      for (const capability of fs.readdirSync(specs)) {
        const delta = parseDelta(read(path.join(specs, capability, 'spec.md')));
        for (const req of [...delta.added, ...delta.modified]) reqs.push(`${capability}/${req.id}`);
      }
    }
    return { id, files: designFiles(read(path.join(folder, 'design.md'))), reqs };
  });
}

function mapRows(dir) {
  const rows = [];
  for (const line of read(path.join(dir, WORKSPACE, 'feature-map.md')).split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells.length < 6 || /^-+$/.test(cells[1]) || cells[1] === 'Feature (spec)' || cells[1] === '(none)') continue;
    rows.push({ capability: cells[1], paths: (cells.slice(4, -1).join(' ').match(/[A-Za-z0-9_.@/-]+/g) || []).filter((token) => token.includes('/') || token.includes('.')).map(normPath) });
  }
  return rows;
}

function stemOf(file) {
  return path.basename(file).replace(/\.[^.]+$/, '').replace(/\.(test|spec)$/i, '');
}

function testStem(file) {
  return stemOf(file).replace(/^test_/i, '').replace(/(_test|\.test|\.spec|Test)$/i, '').toLowerCase();
}

function acsNear(dir, files) {
  const acs = new Set();
  const sources = files.filter((file) => !isTestFile(file));
  for (const file of files) {
    if (isTestFile(file)) for (const ac of read(path.join(dir, file)).match(/\bAC-[A-Za-z0-9-]+\b/g) || []) acs.add(ac);
  }
  if (!sources.length) return acs;
  for (const testFile of walkTestFiles(dir)) {
    const text = fs.readFileSync(testFile, 'utf8');
    const tags = text.match(/\bAC-[A-Za-z0-9-]+\b/g);
    if (!tags) continue;
    const name = testStem(testFile);
    const near = sources.some((source) => {
      const stem = stemOf(source);
      if (stem.toLowerCase() === name) return true;
      const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:from|require|import|include|use|source)\\b[^\\n]*[/'"\\s.]${escaped}(?:['"\\s./;)]|$)`, 'i').test(text);
    });
    if (near) for (const ac of tags) acs.add(ac);
  }
  return acs;
}

export function findOrigins(dir, description, extraFiles = []) {
  const reqs = currentReqs(dir);
  const scores = new Map();
  const bump = (key, points, reason) => {
    if (!reqs.has(key)) return;
    const entry = scores.get(key) || { score: 0, reasons: new Set() };
    entry.score += points;
    entry.reasons.add(reason);
    scores.set(key, entry);
  };
  const files = [...new Set([...extraFiles.map(normPath), ...changedFiles(dir)])].filter(Boolean);
  const records = changeRecords(dir);

  for (const ac of acsNear(dir, files)) {
    let hit = false;
    for (const req of reqs.values()) {
      if (req.acs.has(ac)) {
        bump(req.key, 5, 'ac');
        hit = true;
      }
    }
    if (hit) continue;
    const lower = ac.toLowerCase();
    const owner = records.filter((record) => lower.startsWith(`ac-${record.id.toLowerCase()}-`)).sort((a, b) => b.id.length - a.id.length)[0];
    for (const key of owner?.reqs || []) bump(key, 3, 'ac');
  }
  for (const file of files) {
    for (const record of records) {
      if (record.files.some((listed) => matchesPath(file, listed))) for (const key of record.reqs) bump(key, 3, 'file');
    }
    for (const row of mapRows(dir)) {
      if (row.paths.some((listed) => matchesPath(file, listed))) {
        for (const req of reqs.values()) if (req.capability === row.capability) bump(req.key, 1, 'map');
      }
    }
  }
  const wanted = [...new Set(words(description))];
  if (wanted.length) {
    for (const req of reqs.values()) {
      const title = new Set(words(req.title));
      const body = new Set(words(req.body.replace(/\bAC-[A-Za-z0-9-]+\b/g, '')));
      const hits = wanted.filter((word) => title.has(word) || body.has(word));
      const points = hits.reduce((sum, word) => sum + (title.has(word) ? 2 : 1), 0);
      if (points >= 2) bump(req.key, points, `kw:${hits.slice(0, 3).join(',')}`);
    }
  }
  const ranked = [...scores.entries()]
    .map(([key, entry]) => ({ ...reqs.get(key), score: entry.score, reason: [...entry.reasons].join('+') }))
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  return { files, candidates: ranked.slice(0, MAX_LINES) };
}

function lookupReq(dir, wanted) {
  const [capability, id] = wanted.includes('/') ? wanted.split('/') : ['', wanted];
  const hits = [...currentReqs(dir).values()].filter((req) => req.id === id && (!capability || req.capability === capability));
  if (!hits.length) throw new Error(`${wanted} is not in ${WORKSPACE}/specs. Run without --req to search, or fix the id.`);
  return { ...hits[0], score: 0, reason: 'given' };
}

function commandLine(dir, key) {
  const match = read(path.join(dir, 'scripts', 'commands.env')).match(new RegExp(`^${key}=(.*)$`, 'm'));
  const value = match ? match[1].trim().replace(/^["']|["']$/g, '') : '';
  return value && !/<[A-Z_]+>/.test(value) ? value : '';
}

function proposalText({ id, description, origin, hotfix, now }) {
  const lines = [
    `# Proposal: ${id}`,
    '',
    '## Goal',
    '',
    `Fix: ${description}`,
    '',
    '## Out of scope',
    '',
    '- Refactors and changes outside the broken path',
    '',
    '## Must not change',
    '',
    '- Existing tests and the spec of the origin requirement',
    '',
    `Origin: ${origin ? `${origin.capability}/${origin.id} ${origin.title}` : 'none'}`,
    `Fixes: ${origin ? origin.id : 'none'}`,
    'Kind: fix',
    'Tier: tier-0',
    'Risk: low',
    'Feature flag: none',
    'Approved-by:',
  ];
  if (hotfix) {
    const due = new Date(now.getTime() + 24 * 3600 * 1000).toISOString().slice(0, 10);
    lines.push('Hotfix: yes', `Opened: ${now.toISOString()}`, `Follow-up due: ${due}`, 'Follow-up:');
  }
  return `${lines.join('\n')}\n`;
}

function designText({ id, files, dir, hotfix }) {
  const test = commandLine(dir, 'TEST_CMD');
  const lines = [`# Design: ${id}`, '', '## Files', ''];
  if (files.length) lines.push(...files.slice(0, 8).map((file) => `- \`${file}\`: the broken path`));
  else lines.push('- Add each file you change here, one backticked path per line.');
  lines.push(
    '',
    '## Interfaces',
    '',
    `- None. The spec is unchanged${hotfix ? '; a follow-up spec is due' : ''}.`,
    '',
    '## Verify',
    '',
    test ? `- \`${test}\` with one new failing repro test, then \`bash scripts/sdk check\`` : '- One new failing repro test, then `bash scripts/sdk check`',
    '',
    '## Risks',
    '',
    '- The fix widens past the broken path.',
  );
  return `${lines.join('\n')}\n`;
}

function candidateLine(req) {
  const title = req.title.length > 48 ? `${req.title.slice(0, 47)}…` : req.title;
  return `${req.id}  ${req.capability}  ${title}  (${req.reason})`;
}

export function createFix(dir, description, options = {}) {
  const now = options.now || new Date();
  const report = splitReport(description);
  const text = oneLine(report.summary);
  if (!text) throw new Error('Missing bug description. Example: sdk fix "login fails after password reset"');
  if (!fs.existsSync(path.join(dir, WORKSPACE, 'config.yaml'))) throw new Error('Not initialized. Run specs-driven-kit init in the repo.');
  const goal = text.length > 200 ? `${text.slice(0, 199)}…` : text;
  const extra = [...new Set([...(options.files || []).map(normPath).filter(Boolean), ...pathsInText(dir, description)])];
  let candidates;
  let files;
  if (options.req) {
    candidates = [lookupReq(dir, options.req)];
    files = extra;
  } else {
    ({ candidates, files } = findOrigins(dir, text, extra));
  }
  const origin = candidates[0] || null;
  // Files for the plan: the ones given or changed, else the files the origin change listed.
  const planFiles = [...extra, ...files.filter((file) => !isTestFile(file) && !KIT_FILE.test(file))];
  if (!planFiles.length && origin) {
    for (const record of changeRecords(dir)) if (record.reqs.includes(origin.key)) planFiles.push(...record.files.filter((file) => !file.startsWith(`${WORKSPACE}/`)));
  }
  const unique = [...new Set(planFiles)];

  const base = slugFor(text);
  let id = base;
  // The same bug text again reuses its change and only relinks the origin; a different bug with the same slug gets -2.
  const sameBug = (name) => read(path.join(changeDir(dir, name), 'proposal.md')).includes(`\nFix: ${goal}\n`) && /^Fixes:/m.test(read(path.join(changeDir(dir, name), 'proposal.md')));
  let relink = false;
  for (let n = 2; fs.existsSync(changeDir(dir, id)); n += 1) {
    if (sameBug(id)) {
      relink = true;
      break;
    }
    id = `${base}-${n}`;
  }
  const existing = path.join(changeDir(dir, id), 'proposal.md');
  assertId(id);
  const hotfix = relink ? /^Hotfix:\s*yes/m.test(read(existing)) : Boolean(options.hotfix);
  if (!options.dryRun) {
    const folder = changeDir(dir, id);
    fs.mkdirSync(folder, { recursive: true });
    if (relink) {
      const previous = read(existing);
      const next = previous
        .replace(/^Origin:.*$/m, `Origin: ${origin ? `${origin.capability}/${origin.id} ${origin.title}` : 'none'}`)
        .replace(/^Fixes:.*$/m, `Fixes: ${origin ? origin.id : 'none'}`);
      fs.writeFileSync(existing, /^Kind:/m.test(next) ? next : next.replace(/^(Fixes:.*)$/m, '$1\nKind: fix'));
    } else {
      fs.writeFileSync(path.join(folder, 'proposal.md'), proposalText({ id, description: goal, origin, hotfix, now }));
      fs.writeFileSync(path.join(folder, 'design.md'), designText({ id, files: unique, dir, hotfix }));
    }
  }
  return { id, tier: 'tier-0', fixes: origin ? origin.id : 'none', hotfix, relinked: relink, dryRun: Boolean(options.dryRun), candidates: candidates.map(({ key, capability, id: reqId, title, reason }) => ({ key, capability, id: reqId, title, reason })), lines: candidates.map(candidateLine) };
}

export function formatFix(result) {
  const lines = [...result.lines];
  if (!lines.length) lines.push('no origin REQ found');
  const verb = result.dryRun ? 'would create' : result.relinked ? 'relinked' : 'created';
  lines.push(`${verb} ${result.id}  tier-0  Fixes: ${result.fixes}${result.hotfix ? `  branch: hotfix/${result.id}  follow-up spec due in 1 day` : ''}`);
  lines.push('next: one failing repro test, minimal fix, bash scripts/sdk check');
  return `${lines.join('\n')}\n`;
}

const DAY = 24 * 3600 * 1000;

// Hotfix changes (open, or archived in the last 30 days) with no follow-up spec linked after 1 day.
export function staleHotfixes(dir, now = new Date()) {
  const root = path.join(dir, WORKSPACE, 'changes');
  if (!fs.existsSync(root)) return [];
  const folders = fs.readdirSync(root).filter((name) => name !== 'archive').map((name) => ({ id: name, folder: path.join(root, name) }));
  const archive = path.join(root, 'archive');
  if (fs.existsSync(archive)) {
    for (const name of fs.readdirSync(archive)) {
      const date = Date.parse(name.slice(0, 10));
      if (Number.isNaN(date) || now.getTime() - date <= 30 * DAY) folders.push({ id: name.replace(/^\d{4}-\d{2}-\d{2}-/, ''), folder: path.join(archive, name) });
    }
  }
  const known = (value) => {
    const wanted = value.replace(/^`|`$/g, '').trim();
    if (!wanted) return false;
    if (fs.existsSync(path.join(dir, wanted))) return true;
    return folders.some((entry) => entry.id === wanted);
  };
  const stale = [];
  for (const { id, folder } of folders) {
    const proposal = read(path.join(folder, 'proposal.md'));
    if (!/^Hotfix:\s*yes\s*$/m.test(proposal)) continue;
    const opened = Date.parse((proposal.match(/^Opened:\s*(\S+)/m) || [])[1] || '');
    if (Number.isNaN(opened) || now.getTime() - opened <= DAY) continue;
    const link = ((proposal.match(/^Follow-up:[ \t]*(.*)$/m) || [])[1] || '').trim();
    if (link && known(link) && link !== id) continue;
    stale.push({ id, link });
  }
  return stale;
}
