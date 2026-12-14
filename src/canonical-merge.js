import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from './config.js';
import { detectOverlaps, nativeHooksActive } from './overlaps.js';
import { manifestHash, readCanonical, readManifest } from './prune.js';

const WORKFLOW = /^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/;
const PR_PATH = /^(?:(?:docs|\.github)\/)?pull_request_template\.md$|^\.github\/pull_request_template\/[A-Za-z0-9_.-]+\.md$/i;
const OWNERS_PATH = /^(?:(?:docs|\.github)\/)?CODEOWNERS$/;

function safeFile(dir, rel) {
  const parts = rel.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) return null;
  let file = dir;
  for (let index = 0; index < parts.length; index += 1) {
    file = path.join(file, parts[index]);
    let stat;
    try {
      stat = fs.lstatSync(file);
    } catch (error) {
      return error.code === 'ENOENT' && index === parts.length - 1 ? { file, missing: true } : null;
    }
    if (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) return null;
  }
  return { file, missing: false };
}

function prChecklist(text) {
  const marker = '<!-- specs-driven-kit:init-checklist -->';
  if (text.includes(marker)) return { content: text };
  return { content: `${text}${text.endsWith('\n') ? '' : '\n'}\n${marker}\n## Specs-Driven Checklist\n\n- [ ] Link the spec, plan, or ticket (or explain the one-sentence change).\n- [ ] Review the approved scope and link evidence for each acceptance criterion.\n- [ ] \`bash scripts/sdk check\` and the project's tests passed.\n` };
}

function ownersRules(text, owner) {
  const login = String(owner || '').replace(/^@/, '');
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\/[A-Za-z0-9_][A-Za-z0-9_-]{0,99})?$/.test(login)) {
    return { note: 'Set an explicit GitHub owner before adding CODEOWNERS rules.' };
  }
  const marker = '# specs-driven-kit:init-owners';
  if (text.includes(marker)) return { content: text };
  // GitHub uses the last match. Putting these first preserves the authority of
  // every existing broad or narrow rule, and only fills uncovered paths.
  const existing = new Set(text.split('\n').map((line) => line.trim().split(/\s+/)[0]));
  const rules = ['/specs-driven/config.yaml', '/.github/workflows/'].filter((pattern) => !existing.has(pattern));
  if (!rules.length) return { content: text };
  return { content: `${marker}\n${rules.map((pattern) => `${pattern} @${login}`).join('\n')}\n\n${text}` };
}

function hookContent(text, rel) {
  const isPreCommit = rel.endsWith('/pre-commit');
  const gate = isPreCommit ? 'pre-commit.sh' : 'ci-gates.sh';
  const args = isPreCommit ? '' : ' test';
  const call = `bash scripts/${gate}${args}`;
  if (new RegExp(`^\\s*(?:exec\\s+)?bash\\s+(?:"\\$root/)?scripts/${gate.replace('.', '\\.')}["']?${args}(?:\\s|$)`, 'm').test(text)) return { content: text };
  if (!text) return { content: `#!/usr/bin/env bash\n${call}\n` };
  // Keep non-shell hooks untouched. For shell hooks, run the kit gate before
  // the existing logic so an existing exit/exec cannot skip the new gate.
  const shebang = text.match(/^#!(?:\s*\/[^\s]+\/|\s*\/usr\/bin\/env\s+)(?:ba|da|z|k)?sh(?:[ \t][^\n]*)?\n/);
  if (!shebang) return { note: 'This hook is not an ordinary shell script. Keep its interpreter and add the kit gate in the project’s hook language.' };
  const at = shebang[0].length;
  return { content: `${text.slice(0, at)}# specs-driven-kit:init-hook\n${call} || exit $?\n${text.slice(at)}` };
}

function indentOf(line) {
  return line.match(/^ */)[0].length;
}

function structuralLine(lines, start, stop, indent, pattern) {
  return lines.findIndex((line, index) => index >= start && index < stop && indentOf(line) === indent && pattern.test(line.trimStart()));
}

function blockEnd(lines, start, indent) {
  const end = lines.findIndex((line, at) => at > start && line.trim() && !line.trimStart().startsWith('#') && indentOf(line) <= indent);
  return end === -1 ? lines.length : end;
}

// Mechanical additions only for unambiguous "jobs -> single checkout job ->
// steps" workflows. We don't rewrite arbitrary YAML or add execution to an
// elevated trigger (pull_request_target/workflow_run). Complex layouts are
// reported as review items with no mutations.
function ciGates(text) {
  const ambiguous = { note: 'Review the CI structure with the owner before wiring checkout, the Gitleaks action, and the test gate.' };
  if (/(?:\bpull_request_target\b|\bworkflow_run\b)/.test(text) || /^defaults\s*:/m.test(text) || /^\s*\t/m.test(text)) return ambiguous;
  const lines = text.split('\n');
  const jobs = lines.findIndex((line) => /^jobs:\s*(?:#.*)?$/.test(line));
  if (jobs < 0) return ambiguous;
  const jobsEnd = blockEnd(lines, jobs, 0);
  const jobRows = [];
  for (let at = jobs + 1; at < jobsEnd; at += 1) {
    if (indentOf(lines[at]) === 2 && /^[A-Za-z0-9_-]+:\s*(?:#.*)?$/.test(lines[at].trimStart())) jobRows.push(at);
  }
  const candidates = [];
  for (const [index, job] of jobRows.entries()) {
    const end = jobRows[index + 1] ?? jobsEnd;
    const steps = structuralLine(lines, job + 1, end, 4, /^steps:\s*(?:#.*)?$/);
    if (steps < 0) continue;
    const stepsEnd = blockEnd(lines, steps, 4);
    const rows = [];
    for (let at = steps + 1; at < stepsEnd; at += 1) {
      if (indentOf(lines[at]) === 6 && /^-\s+\w/.test(lines[at].trimStart())) rows.push(at);
    }
    const checkout = [];
    for (const [n, start] of rows.entries()) {
      const stop = rows[n + 1] ?? stepsEnd;
      const header = lines.slice(start, stop).some((line, i) =>
        indentOf(line) === (i ? 8 : 6) && /^(-\s+)?uses:\s*['"]?actions\/checkout@[^\s#'"]+/.test(line.trimStart()));
      if (header) checkout.push({ start, stop });
    }
    if (checkout.length !== 1) continue;
    const defaults = structuralLine(lines, job + 1, end, 4, /^defaults:/);
    if (defaults >= 0) return ambiguous;
    const commands = lines.slice(steps + 1, stepsEnd).join('\n');
    const tests = /\b(?:ci-gates\.sh test|pnpm[^\n]*\b(?:test|vitest|jest)|npm(?: run)? test|yarn test|bun test|pytest|go test|cargo test|flutter test)\b/.test(commands);
    candidates.push({ job, end, steps, stepsEnd, tests, ...checkout[0] });
  }
  const testJobs = candidates.filter((entry) => entry.tests);
  const target = candidates.length === 1 ? candidates[0] : testJobs.length === 1 ? testJobs[0] : undefined;
  if (!target) return ambiguous;
  const { job, end, steps, stepsEnd, start, stop } = target;
  const runsOn = lines[structuralLine(lines, job + 1, end, 4, /^runs-on:/)] || '';
  // Only standard hosted Ubuntu labels are guaranteed to support the kit's
  // pip-based Semgrep step. Do not install extra tools on custom runners.
  const ubuntu = /^ {4}runs-on:\s*['"]?ubuntu-(?:latest|\d+\.\d+)['"]?\s*(?:#.*)?$/.test(runsOn);
  const notes = ubuntu ? undefined : 'Skipped adding Semgrep on a self-hosted, custom, or non-Ubuntu runner.';
  const checkoutText = lines.slice(start, stop).join('\n');
  if (/^\s+(?:path|repository|ref|if|continue-on-error|sparse-checkout|filter|working-directory):/m.test(checkoutText)) return ambiguous;
  const withAt = structuralLine(lines, start + 1, stop, 8, /^with:/);
  const depth = structuralLine(lines, start + 1, stop, 10, /^fetch-depth:/);
  if (withAt >= 0 && !/^ {8}with:\s*(?:#.*)?$/.test(lines[withAt])) return ambiguous;
  if (depth >= 0 && (withAt < 0 || !/^ {10}fetch-depth:\s*['"]?\d+['"]?\s*(?:#.*)?$/.test(lines[depth]))) return ambiguous;
  const stepBody = lines.slice(steps + 1, stepsEnd).join('\n');
  const gitleaks = /^\s*(?:-\s+)?uses:\s*['"]?\.\/\.github\/actions\/gitleaks(?:['"]?\s*(?:#.*)?$)/m.test(stepBody);
  const test = /^\s*(?:-\s+)?run:\s*['"]?bash scripts\/ci-gates\.sh test['"]?\s*(?:#.*)?$/m.test(stepBody);
  // Keep empty final lines and next top-level or job section intact.
  let insert = stepsEnd;
  while (insert > stop && !lines[insert - 1].trim()) insert -= 1;
  const tail = [];
  if (!test) tail.push('      - name: SDK test gate', '        shell: bash', '        run: bash scripts/ci-gates.sh test');
  if (ubuntu && !/\bsemgrep\s+ci\b/.test(stepBody)) {
    tail.push('      - name: SDK Semgrep', '        shell: bash', '        run: |', '          python3 -m pip install --disable-pip-version-check "semgrep==1.188.0"', '          semgrep ci --config p/default');
  }
  let afterCheckout = Math.min(stop, insert);
  while (afterCheckout > start + 1 && !lines[afterCheckout - 1].trim()) afterCheckout -= 1;
  lines.splice(insert, 0, ...tail);
  if (!gitleaks) {
    lines.splice(afterCheckout, 0, '      - name: SDK Gitleaks', '        uses: ./.github/actions/gitleaks', '        with:', '          base-ref: ${{ github.event.pull_request.base.ref }}');
  }
  if (depth >= 0) lines[depth] = lines[depth].replace(/(fetch-depth:\s*)['"]?\d+['"]?/, (_all, key) => `${key}0`);
  else if (withAt >= 0) lines.splice(withAt + 1, 0, '          fetch-depth: 0');
  else lines.splice(start + 1, 0, '        with:', '          fetch-depth: 0');
  return { content: lines.join('\n'), note: notes };
}

function reviewerPrompt(text) {
  if (/\bREVIEW\.md\b/.test(text)) return { content: text };
  const lines = text.split('\n');
  const candidates = [];
  for (let at = 0; at < lines.length; at += 1) {
    if (!/^\s*(?:-\s+)?uses:\s*['"]?anthropics\/claude-code-action@[^\s'"]+/i.test(lines[at])) continue;
    const start = /^\s*-\s+/.test(lines[at]) ? at : lines.findLastIndex((line, index) => index < at && /^\s*-\s+/.test(line) && indentOf(line) < indentOf(lines[at]));
    if (start < 0) continue;
    const end = blockEnd(lines, start, indentOf(lines[start]));
    const prompt = structuralLine(lines, start + 1, end, indentOf(lines[start]) + 4, /^prompt:\s*[|>][+-]?\s*(?:#.*)?$/);
    if (prompt >= 0) candidates.push(prompt);
  }
  if (candidates.length !== 1) return { note: 'Add “Read REVIEW.md” to the existing Claude action’s review prompt; the kit did not rewrite an ambiguous prompt.' };
  const prompt = candidates[0];
  let end = blockEnd(lines, prompt, indentOf(lines[prompt]));
  while (end > prompt + 1 && !lines[end - 1].trim()) end -= 1;
  const body = lines.slice(prompt + 1, end).find((line) => line.trim());
  if (!body) return { note: 'Existing review prompt has no normal block content; add “Read REVIEW.md” after reviewing the workflow.' };
  lines.splice(end, 0, `${' '.repeat(indentOf(body))}Read REVIEW.md and apply the project’s review rules.`);
  return { content: lines.join('\n') };
}

export function mergeCanonical(dir, { dryRun = false } = {}) {
  const choices = readCanonical(dir);
  const overlaps = new Map(detectOverlaps(dir).map((entry) => [entry.id, entry]));
  const results = [];
  function merge(rel, transform, { create = false } = {}) {
    const target = safeFile(dir, rel);
    if (!target || (target.missing && !create)) {
      results.push({ path: rel, action: 'skip', note: 'Not a regular in-repository file; left unchanged.' });
      return;
    }
    const before = target.missing ? '' : fs.readFileSync(target.file, 'utf8');
    if (before.includes('\0')) {
      results.push({ path: rel, action: 'skip', note: 'Not a text file; left unchanged.' });
      return;
    }
    const newline = before.includes('\r\n') ? '\r\n' : '\n';
    const { content, note } = transform(before.replace(/\r\n/g, '\n'));
    const after = typeof content === 'string' ? content.replace(/\n/g, newline) : before;
    if (before === after) {
      if (note) results.push({ path: rel, action: 'skip', note });
      return;
    }
    if (!dryRun) {
      const flags = fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW | (target.missing ? fs.constants.O_CREAT | fs.constants.O_EXCL : fs.constants.O_TRUNC);
      fs.writeFileSync(target.file, after, { flag: flags, mode: target.missing && create ? 0o755 : 0o644 });
    }
    results.push({ path: rel, action: dryRun ? (target.missing ? 'would-create' : 'would-merge') : (target.missing ? 'create' : 'merge'), ...(note ? { note } : {}) });
  }
  for (const [id, entry] of Object.entries(choices)) {
    if (entry?.choice !== 'keep-theirs' || typeof entry.path !== 'string') continue;
    if (!overlaps.get(id)?.existing.includes(entry.path)) continue;
    const rel = entry.path;
    if (id === 'pr-template' && PR_PATH.test(rel)) merge(rel, prChecklist);
    if (id === 'codeowners' && OWNERS_PATH.test(rel)) merge(rel, (text) => ownersRules(text, readConfig(dir)?.owner));
    if (id === 'ci' && WORKFLOW.test(rel)) merge(rel, ciGates);
    if (id === 'agent-review' && WORKFLOW.test(rel)) {
      merge(rel, reviewerPrompt);
      const duplicate = '.github/workflows/agent-review.yml';
      if (rel !== duplicate) {
        const originalHash = readManifest(dir)[duplicate];
        const target = safeFile(dir, duplicate);
        if (target && !target.missing) {
          if (originalHash && manifestHash(fs.readFileSync(target.file, 'utf8')) === originalHash) {
            if (!dryRun) fs.unlinkSync(target.file);
            results.push({ path: duplicate, action: dryRun ? 'would-prune' : 'prune', note: 'Removed the unchanged kit reviewer; the owner kept the existing workflow.' });
          } else {
            results.push({ path: duplicate, action: 'skip', note: 'The second reviewer is edited or not kit-owned; have the owner choose what to remove.' });
          }
        }
      }
    }
    if (id === 'hooks' && rel === '.githooks/' && nativeHooksActive(dir)) {
      for (const hook of ['pre-commit', 'pre-push']) merge(rel + hook, (text) => hookContent(text, rel + hook), { create: true });
    }
  }
  return results;
}
