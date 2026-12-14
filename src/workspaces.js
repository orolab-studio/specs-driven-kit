import fs from 'node:fs';
import path from 'node:path';

export function detectedPackageManager(dir, pkg = {}) {
  const pinned = /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager || '')?.[1];
  if (pinned) return pinned;
  const locks = {
    pnpm: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'],
    yarn: ['yarn.lock'],
    bun: ['bun.lock', 'bun.lockb'],
    npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  };
  return Object.entries(locks).find(([, names]) => names.some((name) => fs.existsSync(path.join(dir, name))))?.[0] || 'npm';
}

// Read the simple scalar-list forms pnpm documents for its packages key.
// Ignore other YAML declarations and values we cannot interpret, rather than
// guessing paths or expanding shell syntax.
function pnpmPatterns(dir) {
  let text;
  try { text = fs.readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf8'); }
  catch { return []; }
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => /^packages:[ \t]*(?:\[|#|$)/.test(line));
  if (at < 0) return [];
  const inline = /^packages:[ \t]*\[([^\n]*)\][ \t]*(?:#.*)?$/.exec(lines[at]);
  const values = inline ? inline[1].split(',') : [];
  if (!inline) {
    for (const line of lines.slice(at + 1)) {
      if (/^\s*(?:#|$)/.test(line)) continue;
      const item = /^\s*-\s+(.+)$/.exec(line);
      if (!item) break;
      values.push(item[1]);
    }
  }

  return values.map((raw) => raw.trim().replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2'));
}

function descendants(dir, parts, current = '', budget = { remaining: 10000 }) {
  if (budget.remaining-- <= 0) return [];
  if (!parts.length) return current ? [current] : [];
  const [part, ...rest] = parts;
  let entries;
  try { entries = fs.readdirSync(path.join(dir, current), { withFileTypes: true }); }
  catch { return []; }
  const children = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules');
  if (part === '**') return [
    ...descendants(dir, rest, current, budget),
    ...children.flatMap((child) => descendants(dir, parts, current ? `${current}/${child.name}` : child.name, budget)),
  ];
  const regexp = new RegExp(`^${part.replaceAll('.', '\\.').replaceAll('*', '[^/]*').replaceAll('?', '[^/]')}$`);
  return children.filter((child) => regexp.test(child.name))
    .flatMap((child) => descendants(dir, rest, current ? `${current}/${child.name}` : child.name, budget));
}

export function workspacePackages(dir, pkg = {}) {
  const manager = detectedPackageManager(dir, pkg);
  const npmPatterns = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages;
  const patterns = manager === 'pnpm' ? pnpmPatterns(dir) : Array.isArray(npmPatterns) ? npmPatterns : [];
  const paths = new Set();
  const excluded = new Set();
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue;
    const exclude = pattern.startsWith('!');
    const scalar = (exclude ? pattern.slice(1) : pattern).replace(/^\.\//, '').replace(/\/$/, '');
    const parts = scalar.split('/');
    if (!/^[A-Za-z0-9_./*?-]+$/.test(scalar) || parts.some((part) => part === '.' || part === '..' || !part)) continue;
    for (const candidate of descendants(dir, parts)) (exclude ? excluded : paths).add(candidate);
  }
  return [...paths].filter((rel) => !excluded.has(rel)).sort().flatMap((rel) => {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, rel, 'package.json'), 'utf8'));
      return manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? [{ rel, manifest }] : [];
    } catch { return []; }
  });
}
