import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AREA_SKILLS, CORE_SKILLS, TOOLS, WORKSPACE } from './constants.js';
import { skillRoot } from './layout.js';

// The manifest records the sha256 of every file the kit wrote, so a later run
// can tell "the kit wrote this and nobody touched it" from "the user edited it".
export const MANIFEST = path.join(WORKSPACE, 'manifest.json');

const ALL_SKILLS = [...new Set([...CORE_SKILLS, ...Object.values(AREA_SKILLS).flat()])];

function sha(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function posix(rel) {
  return rel.split(path.sep).join('/');
}

function lstat(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

function readManifestFile(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
    if (parsed && typeof parsed === 'object') {
      return {
        files: parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files) ? parsed.files : {},
        removed: Array.isArray(parsed.removed) ? parsed.removed.filter(safeRel) : [],
        accepted: parsed.accepted && typeof parsed.accepted === 'object' && !Array.isArray(parsed.accepted) ? parsed.accepted : {},
        canonical: parsed.canonical && typeof parsed.canonical === 'object' && !Array.isArray(parsed.canonical) ? parsed.canonical : {},
      };
    }
  } catch {
    // A missing or broken manifest only means fewer files can be proven unmodified.
  }
  return { files: {}, canonical: {}, removed: [], accepted: {} };
}

export function readManifest(dir) {
  return readManifestFile(dir).files;
}

// Decisions about files that overlap the kit's: purpose -> { choice, path }.
export function readCanonical(dir) {
  return readManifestFile(dir).canonical;
}

export function readRemoved(dir) {
  return readManifestFile(dir).removed;
}

export function readAccepted(dir) {
  return readManifestFile(dir).accepted;
}

function safeRel(rel) {
  return typeof rel === 'string' && /^[A-Za-z0-9._/-]+$/.test(rel) &&
    rel.split('/').every((part) => part && part !== '.' && part !== '..' && part !== '.git');
}

function writeManifest(dir, { files, canonical, removed, accepted }) {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  const file = path.join(dir, MANIFEST);
  if (behindSymlink(dir, posix(MANIFEST)) || lstat(file)?.isSymbolicLink()) {
    throw new Error('Refusing to write a manifest through a symlink.');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = {
    version: 1,
    files: sorted,
    ...(Object.keys(canonical).length ? { canonical } : {}),
    ...(removed.length ? { removed: [...new Set(removed)].sort() } : {}),
    ...(Object.keys(accepted).length ? { accepted } : {}),
  };
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
}

export function recordCanonical(dir, decisions) {
  const current = readManifestFile(dir);
  writeManifest(dir, { ...current, canonical: { ...current.canonical, ...decisions } });
}

export function recordAccepted(dir, id, record) {
  const manifest = readManifestFile(dir);
  if (record) manifest.accepted[id] = record;
  else delete manifest.accepted[id];
  writeManifest(dir, manifest);
}

export const DEVCONTAINER_FILES = [
  '.devcontainer/devcontainer.json',
  '.devcontainer/init-firewall.sh',
  '.devcontainer/firewall-allow.txt',
];
export const REVIEW_FILES = ['.github/workflows/agent-review.yml', 'scripts/review-cap.sh'];
const REMOVABLE_FEATURES = { devcontainer: DEVCONTAINER_FILES, 'agent-review': REVIEW_FILES };

export function devcontainerDisabled(removed) {
  return DEVCONTAINER_FILES.every((rel) => removed.includes(rel));
}

// Only an explicit owner action records an opt-out. Manual deletions may be accidental
// and unselected/pruned files must still come back when the owner re-enables their level.
export function removeOwnedPaths(dir, names, { dryRun = false } = {}) {
  const manifest = readManifestFile(dir);
  const paths = new Map();
  for (const name of names) {
    const feature = Object.hasOwn(REMOVABLE_FEATURES, name) && REMOVABLE_FEATURES[name];
    for (const rel of feature || [name]) {
      // User-owned files (including keep-theirs choices) are not eligible for deletion.
      if (!safeRel(rel) || (!feature && !manifest.removed.includes(rel) && !Object.hasOwn(manifest.files, rel))) {
        throw new Error(`Not a kit-owned path or optional feature: ${rel}`);
      }
      if (behindSymlink(dir, rel)) throw new Error(`Refusing to remove a file behind a symlink: ${rel}`);
      const dest = path.join(dir, rel);
      const stat = lstat(dest);
      if (stat && (!stat.isFile() || manifest.files[rel] !== sha(fs.readFileSync(dest, 'utf8')))) {
        if (!feature) throw new Error(`Not an unchanged kit file: ${rel}. Remove it yourself if intended, then run sdk remove again to record it.`);
        // The owner can disable the kit feature even when a team-owned equivalent
        // remains. Do not delete that equivalent.
        paths.set(rel, { path: rel, action: 'kept', note: 'local file kept; kit will no longer install it' });
        continue;
      }
      paths.set(rel, { path: rel, action: stat ? (dryRun ? 'would-remove' : 'remove') : 'skip', note: 'removed by owner' });
    }
  }
  // A retained review workflow can still reference the cap. Opting out of
  // kit maintenance must not silently delete a live workflow dependency.
  const cap = paths.get(REVIEW_FILES[1]);
  const reviewer = paths.get(REVIEW_FILES[0]);
  const reviewerPath = path.join(dir, REVIEW_FILES[0]);
  if (cap && /^(?:would-)?remove$/.test(cap.action) && (!reviewer || reviewer.action === 'kept') &&
    !behindSymlink(dir, REVIEW_FILES[0]) && lstat(reviewerPath)?.isFile() &&
    fs.readFileSync(reviewerPath, 'utf8').includes(REVIEW_FILES[1])) {
    paths.set(REVIEW_FILES[1], { path: REVIEW_FILES[1], action: 'kept', note: 'still used by the retained workflow' });
  }
  if (!dryRun) {
    // Persist the opt-out first so a later setup cannot bring back an already
    // removed path, even when a failure interrupts removal.
    manifest.removed.push(...paths.keys());
    writeManifest(dir, manifest);
    for (const result of paths.values()) {
      if (result.action === 'remove') {
        const dest = path.join(dir, result.path);
        fs.unlinkSync(dest);
        removeEmptyParents(dir, dest);
      }
    }
  }
  return [...paths.values()];
}

export function restoreOwnedPaths(dir, paths) {
  const manifest = readManifestFile(dir);
  manifest.removed = manifest.removed.filter((rel) => !paths.includes(rel));
  writeManifest(dir, manifest);
}

export function manifestHash(text) {
  return sha(text);
}

// Bytes the kit may have written for one plan item. JSON merges are rewritten
// pretty-printed, so both forms count as the kit's own content.
export function variants(item) {
  const out = new Set([item.content]);
  if (item.merge && item.merge !== 'instruction' && item.merge !== 'config' && item.merge !== 'gitignore') {
    try {
      out.add(`${JSON.stringify(JSON.parse(item.content), null, 2)}\n`);
    } catch {
      // not JSON
    }
  }
  return out;
}

export function recordManifest(dir, plan, { dryRun = false } = {}) {
  if (dryRun) return;
  const manifest = readManifestFile(dir);
  const { files } = manifest;
  for (const rel of Object.keys(files)) {
    if (!safeRel(rel) || behindSymlink(dir, rel)) { delete files[rel]; continue; }
    const stat = lstat(path.join(dir, rel));
    if (!stat?.isFile()) delete files[rel];
  }
  for (const item of plan) {
    if (item.linkTo || item.merge === 'config' || item.merge === 'gitignore') continue;
    const stat = lstat(item.dest);
    if (!stat?.isFile()) continue;
    const current = fs.readFileSync(item.dest, 'utf8');
    if (variants(item).has(current)) files[item.rel] = sha(current);
  }
  writeManifest(dir, manifest);
}

// True when a folder above `rel` is a symlink: the file would be reached through a link.
function behindSymlink(dir, rel) {
  const parts = rel.split('/').slice(0, -1);
  let current = dir;
  for (const part of parts) {
    current = path.join(current, part);
    const stat = lstat(current);
    if (!stat) return false;
    if (stat.isSymbolicLink()) return true;
  }
  return false;
}

function removeEmptyParents(dir, file) {
  let current = path.dirname(file);
  const root = path.resolve(dir);
  while (current.startsWith(`${root}${path.sep}`)) {
    let entries;
    try {
      if (!lstat(current)?.isDirectory()) return;
      entries = fs.readdirSync(current);
    } catch {
      return;
    }
    if (entries.length) return;
    fs.rmdirSync(current);
    current = path.dirname(current);
  }
}

// Files the kit can write for ANY tool or area, with every content it could have
// written. `render(primary)` is planInit for a full selection with that primary.
function knownContents(render) {
  const known = new Map();
  for (const primary of TOOLS) {
    for (const item of render(primary)) {
      if (item.linkTo) continue;
      if (!known.has(item.rel)) known.set(item.rel, new Set());
      for (const text of variants(item)) known.get(item.rel).add(text);
    }
  }
  return known;
}

/**
 * Remove kit files that belong to a tool or area that is no longer selected.
 * Only files the kit itself can generate are considered, and only when their
 * content still equals what the kit wrote (manifest hash, or the kit template).
 * Edited files stay and are reported as `kept`.
 */
export function pruneUnselected(dir, plan, render, { dryRun = false } = {}) {
  const results = [];
  const selected = new Set();
  const selectedLinks = new Set();
  for (const item of plan) {
    if (item.linkTo) {
      for (const skill of item.skillFiles || []) selectedLinks.add(`${item.rel}/${skill.name}`);
    } else selected.add(item.rel);
  }
  const manifest = readManifest(dir);
  const known = knownContents(render);
  // Paths no longer rendered may still be owned; names alone are not ownership.
  const removed = new Set(readRemoved(dir));
  const keepCanonical = new Set(Object.values(readCanonical(dir)).filter(({ choice }) => choice === 'keep-theirs').map(({ path: rel }) => rel));
  for (const rel of Object.keys(manifest).sort()) {
    if (!safeRel(rel) || selected.has(rel) || removed.has(rel) || keepCanonical.has(rel) || behindSymlink(dir, rel)) continue;
    const dest = path.join(dir, rel);
    const stat = lstat(dest);
    if (!stat) continue;
    if (!stat.isFile()) continue;
    const current = fs.readFileSync(dest, 'utf8');
    const unmodified = manifest[rel] === sha(current) || Boolean(known.get(rel)?.has(current));
    if (!unmodified) {
      results.push({ path: rel, action: 'kept', note: 'not selected, but edited; kept. Delete it by hand if you do not need it' });
      continue;
    }
    if (!dryRun) {
      fs.unlinkSync(dest);
      removeEmptyParents(dir, dest);
    }
    results.push({ path: rel, action: dryRun ? 'would-prune' : 'prune' });
  }
  // Skill links for tools or areas that are not selected: only symlinks that
  // point at a kit skill folder are touched.
  for (const tool of TOOLS) {
    for (const name of ALL_SKILLS) {
      const rel = `${skillRoot(tool)}/${name}`;
      if (selectedLinks.has(rel)) continue;
      const dest = path.join(dir, rel);
      if (!lstat(dest)?.isSymbolicLink()) continue;
      const target = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
      const isKitTarget = TOOLS.some((other) => target === path.join(dir, skillRoot(other), name));
      if (!isKitTarget) continue;
      if (!dryRun) {
        fs.unlinkSync(dest);
        removeEmptyParents(dir, dest);
      }
      results.push({ path: rel, action: dryRun ? 'would-prune' : 'prune', note: 'skill link' });
    }
  }
  return results;
}
