import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { MARKER } from './constants.js';

const CACHE = ['.sdk', 'label-cache.json'];
const TTL_MS = 30_000;

function run(dir, args) {
  return spawnSync('gh', args, { cwd: dir, encoding: 'utf8', timeout: 8000 });
}

export function readApproval(dir, env = process.env) {
  if (env.SDK_SKIP_GH === '1') return { labels: [], actors: {}, note: '' };
  if (env.PR_LABELS) {
    const actors = {};
    for (const pair of String(env.LABEL_ACTORS || '').split(',')) {
      const [label, login] = pair.split('=');
      if (label && login) actors[label] = login;
    }
    return { labels: String(env.PR_LABELS).split(',').map((item) => item.trim()).filter(Boolean), actors, note: '' };
  }
  const cacheFile = path.join(dir, ...CACHE);
  if (fs.existsSync(cacheFile) && Date.now() - fs.statSync(cacheFile).mtimeMs < TTL_MS) {
    try {
      return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    } catch {
      /* refresh */
    }
  }
  const probe = run(dir, ['pr', 'view', '--json', 'number,labels']);
  if (probe.error?.code === 'ENOENT') {
    return { labels: [], actors: {}, note: 'gh is not installed. Fix: install the GitHub CLI and run gh auth login' };
  }
  if (probe.status !== 0) {
    return { labels: [], actors: {}, note: 'No pull request for this branch. Fix: /sdk:new' };
  }
  let parsed;
  try {
    parsed = JSON.parse(probe.stdout || '{}');
  } catch {
    return { labels: [], actors: {}, note: 'No pull request for this branch. Fix: /sdk:new' };
  }
  const labels = (parsed.labels || []).map((label) => label.name).filter(Boolean);
  const actors = {};
  const repo = run(dir, ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']);
  const name = (repo.stdout || '').trim();
  if (name && parsed.number) {
    const events = run(dir, [
      'api',
      `repos/${name}/issues/${parsed.number}/events`,
      '--jq',
      '.[] | select(.event=="labeled") | "\\(.label.name)=\\(.actor.login)"',
    ]);
    for (const line of (events.stdout || '').split('\n')) {
      const [label, login] = line.split('=');
      if (label && login) actors[label] = login;
    }
  }
  const result = { labels, actors, note: '' };
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, `${JSON.stringify(result)}\n`);
  return result;
}

const PR_TEMPLATES = [
  path.join('.github', 'PULL_REQUEST_TEMPLATE.md'),
  path.join('.github', 'PULL_REQUEST_TEMPLATE', 'specs-driven.md'),
];

// Body for the draft PR: the kit's PR template with the change id filled in,
// so Reference / Ticket and the other sections are there to fill. Falls back
// to the plan path when the repo keeps its own template.
export function draftBody(dir, id) {
  for (const rel of PR_TEMPLATES) {
    const file = path.join(dir, rel);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes(MARKER)) return text.replaceAll('<id>', id);
  }
  return `specs-driven/changes/${id}/`;
}

export function openDraft(dir, id) {
  const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  const folder = path.join('specs-driven', 'changes', id);
  if (!fs.existsSync(path.join(dir, folder))) {
    return { ok: false, message: `No change ${id}.\nFix: /sdk:new ${id}` };
  }
  // Never commit or push a plan on the default branch: move to a branch for this change first.
  const current = git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const originHead = git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).stdout.trim().replace(/^origin\//, '');
  const defaults = new Set(['main', 'master', 'HEAD', originHead].filter(Boolean));
  if (defaults.has(current)) {
    const branch = `change/${id}`;
    const exists = git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0;
    const switched = git(exists ? ['switch', branch] : ['switch', '-c', branch]);
    if (switched.status !== 0) {
      return { ok: false, message: `Could not switch to ${branch}.\n${(switched.stderr || '').trim()}\nFix: commit or stash your work, then bash scripts/worktree-new.sh ${branch}` };
    }
  }
  git(['add', '--', folder]);
  const staged = git(['diff', '--cached', '--quiet']);
  if (staged.status !== 0) {
    const committed = git(['commit', '-m', `plan ${id}`]);
    if (committed.status !== 0) {
      return { ok: false, message: `Could not commit the plan.\n${committed.stderr || ''}\nFix: git status` };
    }
  }
  const pushed = git(['push', '-u', 'origin', 'HEAD']);
  if (pushed.status !== 0) {
    return { ok: false, message: `Could not push the plan.\n${(pushed.stderr || '').trim()}\nFix: git remote add origin <url>` };
  }
  const created = run(dir, ['pr', 'create', '--draft', '--title', `plan ${id}`, '--body', draftBody(dir, id)]);
  if (created.error?.code === 'ENOENT') {
    return { ok: false, message: 'gh is not installed. Fix: install the GitHub CLI and run gh auth login' };
  }
  if (created.status !== 0) {
    return { ok: false, message: `Could not open a draft PR.\n${(created.stderr || '').trim()}\nFix: gh auth login` };
  }
  return { ok: true, message: (created.stdout || '').trim() };
}
