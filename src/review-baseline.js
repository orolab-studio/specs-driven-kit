import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { checkedPath } from './init.js';

const TYPESCRIPT = /\.[cm]?tsx?$/i;
const SOURCE = /\.[cm]?[jt]sx?$|\.(?:vue|svelte|css|scss)$/i;
const EXCLUDE = /(?:^|\/)(?:node_modules|\.git|\.sdk|\.worktrees|worktrees|\.next|\.nuxt|dist|coverage|vendor|generated|fixtures)(?:\/|$)/i;

// This is a reproducible lexical snapshot, not an assertion that every match
// violates a rule. The init author verifies the project's actual standards.
export function reviewBaseline(dir) {
  const listing = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: dir, encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  if (listing.status !== 0) throw new Error('Cannot list project files for REVIEW baseline.');
  const files = new Set(listing.stdout.split('\0').filter((rel) => SOURCE.test(rel) && !EXCLUDE.test(rel)));
  const stats = { read: 0, skipped: 0, ts: 0, explicitAny: 0, eslintDisable: 0, hexColors: 0 };
  for (const rel of files) {
    let text;
    try {
      const file = checkedPath(dir, rel);
      if (fs.statSync(file).size > 1_048_576) { stats.skipped += 1; continue; }
      text = fs.readFileSync(file, 'utf8');
      if (text.includes('\0')) { stats.skipped += 1; continue; }
    } catch { stats.skipped += 1; continue; }
    stats.read += 1;
    if (TYPESCRIPT.test(rel)) {
      stats.ts += 1;
      stats.explicitAny += [...text.matchAll(/(?:[:<,|&]\s*|\bas\s+)any\b/g)].length;
    }
    stats.eslintDisable += [...text.matchAll(/\beslint-disable(?:-next-line|-line)?\b/g)].length;
    stats.hexColors += [...text.matchAll(/(?<![\w/#])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![\w-])/gi)].length;
  }
  return stats;
}

export function formatReviewBaseline(s) {
  return [
    `Baseline: ${s.read} source/style files read (${s.ts} TypeScript, ${s.skipped} skipped).`,
    `Code: ${s.explicitAny} explicit-any candidates; ${s.eslintDisable} eslint-disable mentions.`,
    `UI: ${s.hexColors} hex color candidates.`,
    'Lexical counts, not verified violations. Use project rules to confirm matches and scan any additional rules.',
  ].join('\n');
}
