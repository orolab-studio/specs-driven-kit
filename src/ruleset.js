import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readCanonical } from './prune.js';

const timeout = 8000;
const gh = (dir, args, input) => spawnSync('gh', args, { cwd: dir, encoding: 'utf8', timeout, input });

function readJson(result) {
  if (result.status !== 0) return null;
  try { return JSON.parse(result.stdout); } catch { return null; }
}

function resolveRepo(dir) {
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: dir, encoding: 'utf8' });
  if (remote.status !== 0) return null;
  const url = remote.stdout.trim();
  const origin = url.match(/^(?:(?:https:\/\/github\.com\/)|(?:ssh:\/\/git@github\.com\/)|(?:git@github\.com:))([\w.-]+\/[\w.-]+?)(?:\.git)?$/i);
  const alias = url.match(/^git@([\w.-]+):([\w.-]+\/[\w.-]+?)(?:\.git)?$/);
  const expected = origin?.[1] || alias?.[2];
  if (!expected) return null;
  // Ask gh to resolve an SSH alias in repo context rather than treating the
  // hostname as a GitHub host or silently targeting a different remote.
  const repo = readJson(gh(dir, ['repo', 'view', ...(origin ? [expected] : []), '--json', 'nameWithOwner,defaultBranchRef,url']));
  if (typeof repo?.nameWithOwner !== 'string' || repo.nameWithOwner.toLowerCase() !== expected.toLowerCase()) return null;
  if (typeof repo.url !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo.url)) return null;
  const branch = repo.defaultBranchRef?.name;
  if (typeof branch !== 'string' || !/^[\w./-]+$/.test(branch)) return null;
  return { slug: repo.nameWithOwner, branch };
}

function simpleScalar(raw) {
  const value = raw.trim();
  if (!value) return '';
  const quoted = /^(['"])([^'"\\]*)\1(?:\s*#.*)?$/.exec(value);
  return quoted ? quoted[2] : value.replace(/\s+#.*$/, '');
}

function properties(text) {
  const meaningful = text.split(/\r?\n/).filter((line) => /^\s*[^#\s]/.test(line));
  if (!meaningful.length) return new Map();
  const indent = Math.min(...meaningful.map((line) => /^ */.exec(line)[0].length));
  const output = new Map();
  let name = null;
  for (const raw of meaningful) {
    const line = raw.slice(indent);
    if (/^\s/.test(line)) {
      if (name === null) return null;
      output.get(name).body.push(line);
      continue;
    }
    const prop = /^(?:(\w[\w-]*)|'(\w[\w-]*)'|"(\w[\w-]*)"):\s*(.*)$/.exec(line);
    if (!prop) return null;
    name = prop[1] || prop[2] || prop[3];
    if (output.has(name)) return null;
    output.set(name, { value: simpleScalar(prop[4]), body: [] });
  }
  return output;
}

function literalList(property) {
  const { value, body } = property;
  const list = /^\[(.*)\]$/.exec(value);
  if (list && !body.length) return list[1].split(',').map(simpleScalar);
  if (!value && body.every((line) => /^\s*-\s+/.test(line))) {
    return body.map((line) => simpleScalar(line.replace(/^\s*-\s+/, '')));
  }
  return null;
}

function pullRequestOn(trigger, branch) {
  if (!trigger) return false;
  if (trigger.value) return trigger.value === 'pull_request' || Boolean(literalList(trigger)?.includes('pull_request'));
  const pr = properties(trigger.body.join('\n'))?.get('pull_request');
  if (!pr || pr.value) return false;
  const options = properties(pr.body.join('\n'));
  if (!options || [...options.keys()].some((name) => !['branches', 'types'].includes(name))) return false;
  if (options.has('branches') && !literalList(options.get('branches'))?.includes(branch)) return false;
  if (options.has('types')) {
    const types = literalList(options.get('types')) || [];
    if (!['opened', 'synchronize', 'reopened'].every((type) => types.includes(type))) return false;
  }
  return true;
}

export function staticRequiredChecks(workflow, branch) {
  const parsed = properties(workflow);
  if (!pullRequestOn(parsed?.get('on'), branch)) return [];
  const jobs = parsed?.get('jobs');
  const jobEntries = jobs && !jobs.value && properties(jobs.body.join('\n'));
  if (!jobEntries?.size) return [];
  const names = [];
  for (const [id, job] of jobEntries) {
    const props = !job.value && properties(job.body.join('\n'));
    if (!props?.has('runs-on') || ['uses', 'strategy', 'if', 'continue-on-error'].some((name) => props.has(name))) return [];
    const name = props.get('name')?.value || id;
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._/:()\-]{0,99}$/.test(name) || names.includes(name)) return [];
    names.push(name);
  }
  return names;
}

function ciFor(dir) {
  const canonical = readCanonical(dir).ci;
  const candidates = canonical?.choice === 'keep-theirs'
    ? [canonical.path]
    : ['.github/workflows/ci.yml', '.github/workflows/specs-driven-ci.yml'];
  for (const rel of candidates) {
    if (typeof rel !== 'string' || !/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(rel)) continue;
    try {
      const file = path.join(dir, rel);
      if (!fs.lstatSync(file).isFile()) continue;
      const text = fs.readFileSync(file, 'utf8');
      if (canonical?.choice === 'keep-theirs' || /scripts\/ci-gates\.sh\s+test/.test(text)) return { text, rel };
    } catch { /* a removed workflow is not a ruleset candidate */ }
  }
  return null;
}

function integrationMatches(merged, branch) {
  if (!Array.isArray(merged) || !merged.length || merged.some((pr) => typeof pr?.baseRefName !== 'string')) return false;
  const counts = new Map();
  for (const item of merged) counts.set(item.baseRefName, 1 + (counts.get(item.baseRefName) || 0));
  const target = counts.get(branch) || 0;
  return [...counts].every(([ref, count]) => ref === branch || count < target);
}

export function applyValidatedRuleset(dir, draft) {
  const skip = (reason) => `Ruleset not applied: ${reason}`;
  const repo = resolveRepo(dir);
  if (!repo) return skip('could not verify the GitHub origin/default branch with gh repo view. Check gh auth and the origin remote.');
  const { slug, branch } = repo;
  const api = `repos/${slug}/rulesets`;
  const headers = ['-H', 'Accept: application/vnd.github+json'];
  const listed = gh(dir, ['api', ...headers, api, '--jq', '.[].name']);
  if (listed.status !== 0) return skip(`could not read rulesets for ${slug}. Check gh authentication and repository permissions.`);
  if ((listed.stdout || '').split('\n').includes(draft.name)) return `Ruleset ${draft.name} already applied.`;

  const merged = readJson(gh(dir, ['pr', 'list', '--repo', slug, '--state', 'merged', '--limit', '30', '--json', 'baseRefName']));
  if (!integrationMatches(merged, branch)) return skip(`could not confirm ${branch} is the integration branch for PRs. Keep the existing branch workflow and rules.`);
  const ci = ciFor(dir);
  const checks = ci ? staticRequiredChecks(ci.text, branch) : [];
  if (!checks.length) return skip(`no unambiguous PR CI jobs were found for ${branch}. Verify required checks in GitHub before setting a ruleset.`);
  const statusRule = {
    type: 'required_status_checks',
    parameters: {
      required_status_checks: checks.map((context) => ({ context })),
      strict_required_status_checks_policy: true,
      do_not_enforce_on_create: false,
    },
  };
  const payload = {
    ...draft,
    enforcement: 'active',
    conditions: { ref_name: { include: [`refs/heads/${branch}`], exclude: [] } },
    rules: [...draft.rules.filter((rule) => rule.type !== 'required_status_checks'), statusRule],
  };
  const result = gh(dir, ['api', '--method', 'POST', ...headers, api, '--input', '-'], JSON.stringify(payload));
  if (result.status !== 0) return skip('GitHub rejected the ruleset. Check gh authentication and repository permissions.');
  return `Applied the GitHub ruleset ${draft.name} to ${branch} with checks from ${ci.rel}: ${checks.join(', ')}.`;
}
