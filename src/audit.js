import fs from 'node:fs';
import path from 'node:path';
import { MARKER } from './constants.js';
import { levelsOf } from './levels.js';
import { detectOverlaps } from './overlaps.js';
import { manifestHash, readCanonical, readManifest, variants } from './prune.js';
import { applyPlan, planInit } from './scaffold.js';

export const STATUSES = ['present', 'missing', 'outdated', 'partial', 'conflicting'];

function classify(item, manifest, action) {
  if (item.linkTo) return null;
  if (!fs.existsSync(item.dest)) return { status: 'missing', note: 'setup will create it' };
  if (item.keep) return { status: 'present', note: 'kept as is' };
  const current = fs.readFileSync(item.dest, 'utf8');
  if (variants(item).has(current)) return { status: 'present', note: '' };
  if (item.merge) {
    // Merged files carry user text. The dry run says whether setup would change them.
    if (/^would-(skip)$|^skip$|^unchanged$/.test(action.action)) {
      if (!action.note && item.merge === 'instruction' && current.includes(MARKER)) {
        return { status: 'partial', note: 'the kit block in your file differs from this kit version; --force refreshes it' };
      }
      return action.note ? { status: 'conflicting', note: action.note } : { status: 'present', note: '' };
    }
    return { status: 'partial', note: 'setup will merge the kit content into your file and keep your text' };
  }
  if (manifest[item.rel] && manifest[item.rel] === manifestHash(current)) {
    return { status: 'outdated', note: 'written by an older kit, not edited since: setup updates it in place' };
  }
  if (current.includes(MARKER)) {
    return { status: 'partial', note: 'kit file that was edited or comes from an older kit (no hash to tell); kept. --force overwrites it' };
  }
  return { status: 'conflicting', note: manifest[item.rel] ? 'edited since the kit wrote it; kept' : 'not recorded as written by the kit; kept. Decide whether it replaces the kit file' };
}

/**
 * Inventory of the repo against what setup would write, plus files that do the same
 * job under another name. Read-only: nothing is written or removed.
 */
export async function auditRepo(dir, planOptions, planned = null) {
  const { plan, config } = planned || planInit(dir, planOptions);
  const manifest = readManifest(dir);
  const dry = await applyPlan(plan, { dryRun: true });
  const actions = new Map(dry.map((entry) => [entry.path, entry]));
  const items = [];
  for (const item of plan) {
    const verdict = classify(item, manifest, actions.get(item.rel) || { action: '' });
    if (verdict) items.push({ path: item.rel, ...verdict });
  }
  const summary = Object.fromEntries(STATUSES.map((status) => [status, items.filter((entry) => entry.status === status).length]));
  const overlaps = detectOverlaps(dir, config.components || [], levelsOf(config) || undefined);
  const undecided = overlaps.filter((entry) => entry.needsDecision && !entry.decision);
  return {
    kit: { tools: config.tools, platforms: config.platforms || [], areas: config.areas, levels: config.levels },
    summary,
    items,
    overlaps,
    undecided: undecided.map((entry) => entry.id),
    decisions: readCanonical(dir),
  };
}

// Paths of kit files that setup would update in place (outdated, unedited).
export function outdatedPaths(report) {
  return new Set(report.items.filter((entry) => entry.status === 'outdated').map((entry) => entry.path));
}

export function formatAudit(report) {
  const lines = ['# specs-driven-kit audit', ''];
  lines.push(`Selection: tools ${report.kit.tools.join(', ')}; platforms ${report.kit.platforms.join(', ') || '(none)'}${report.kit.levels ? `; levels ${report.kit.levels.map((level) => `L${level}`).join(' ')}` : ''}.`);
  lines.push(`Kit files: ${STATUSES.map((status) => `${report.summary[status]} ${status}`).join(', ')}.`, '');
  for (const status of ['outdated', 'partial', 'conflicting', 'missing']) {
    const rows = report.items.filter((entry) => entry.status === status);
    if (!rows.length) continue;
    lines.push(`## ${status[0].toUpperCase()}${status.slice(1)} (${rows.length})`, '');
    for (const row of rows) lines.push(`- \`${row.path}\`${row.note ? `: ${row.note}` : ''}`);
    lines.push('');
  }
  lines.push(`## Files that do the same job (${report.overlaps.length})`, '');
  if (!report.overlaps.length) lines.push('None found.', '');
  for (const overlap of report.overlaps) {
    const state = overlap.decision ? `decided: ${overlap.decision}` : overlap.needsDecision ? 'needs a decision' : 'info';
    lines.push(`### ${overlap.id}: ${overlap.purpose} (${state})`, '');
    lines.push(`- Yours: ${overlap.existing.map((rel) => `\`${rel}\``).join(', ')}`);
    lines.push(`- Kit: \`${overlap.kit}\``);
    lines.push(`- Proposal: **${overlap.recommend}**. ${overlap.reason}`, '');
  }
  if (report.undecided.length) {
    lines.push('## Decide', '');
    lines.push('After the owner confirms, record the choices (keep-theirs | replace | keep-both):', '');
    lines.push(`    bash scripts/sdk decide ${report.undecided.map((id) => `${id}=${report.overlaps.find((entry) => entry.id === id).recommend}`).join(' ')}`, '');
    lines.push('Then run `bash scripts/sdk setup --yes`. keep-theirs drops the kit file from setup and `sdk check` follows your file; replace overwrites after a `.sdk-backup` copy.');
  }
  return `${lines.join('\n')}\n`;
}

// "replace" for a file kept under another name: move theirs aside so only one stays.
export function moveReplacedFiles(dir, decisions, { dryRun = false } = {}) {
  const moved = [];
  const overlaps = new Map(detectOverlaps(dir).map((entry) => [entry.id, entry]));
  for (const [id, entry] of Object.entries(decisions)) {
    if (entry.choice !== 'replace') continue;
    const overlap = overlaps.get(id);
    if (!overlap) continue;
    for (const rel of overlap.existing) {
      if (rel === overlap.kit.split(' ')[0]) continue;
      const file = path.join(dir, rel);
      try {
        if (!fs.statSync(file).isFile()) continue;
      } catch {
        continue;
      }
      if (!dryRun) fs.renameSync(file, `${file}.sdk-backup`);
      moved.push({ path: rel, action: dryRun ? 'would-update' : 'update', note: `replaced by the kit file; yours is at ${rel}.sdk-backup` });
    }
  }
  return moved;
}
