import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE } from './constants.js';

function acsIn(text) {
  return [...new Set(text.match(/\bAC-[A-Za-z0-9-]+\b/g) || [])];
}

export function renderFeatureMap(dir) {
  const rows = [];
  const root = path.join(dir, WORKSPACE, 'specs');
  if (fs.existsSync(root)) {
    for (const capability of fs.readdirSync(root).sort()) {
      const spec = path.join(root, capability, 'spec.md');
      if (!fs.existsSync(spec) || !fs.statSync(spec).isFile()) continue;
      const text = fs.readFileSync(spec, 'utf8');
      const reqs = text.match(/^### (REQ-[A-Za-z0-9-]+)/gm) || [];
      const acs = acsIn(text);
      if (reqs.length === 0 && acs.length === 0) continue;
      rows.push(`| ${capability} | ${acs.join(', ') || 'none'} | low | specs-driven/specs/${capability}/spec.md | none |`);
    }
  }
  if (rows.length === 0) rows.push('| (none) | none | low | none | none |');
  return [
    '# Feature map',
    '',
    '| Feature (spec) | Criteria met | Risk | Evidence | Deviations |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

export function featureMapDrift(dir) {
  const mapPath = path.join(dir, WORKSPACE, 'feature-map.md');
  const map = fs.existsSync(mapPath) ? fs.readFileSync(mapPath, 'utf8') : '';
  const missing = [];
  const root = path.join(dir, WORKSPACE, 'specs');
  if (!fs.existsSync(root)) return missing;
  for (const capability of fs.readdirSync(root)) {
    const spec = path.join(root, capability, 'spec.md');
    if (!fs.existsSync(spec) || !fs.statSync(spec).isFile()) continue;
    const text = fs.readFileSync(spec, 'utf8');
    for (const match of text.matchAll(/^### (REQ-[A-Za-z0-9-]+)/gm)) {
      if (!map.includes(match[1]) && !map.includes(capability)) missing.push(match[1]);
    }
  }
  return missing;
}

export function writeFeatureMap(dir) {
  const dest = path.join(dir, WORKSPACE, 'feature-map.md');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, renderFeatureMap(dir));
  return dest;
}
