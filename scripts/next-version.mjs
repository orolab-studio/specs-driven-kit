#!/usr/bin/env node
// Prints the next version from conventional commits since the last v* tag, or nothing.
// --notes prints the commit list instead.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

export function bumpFor(commits) {
  let level = 0;
  for (const { subject, body } of commits) {
    if (/^chore\(release\)/.test(subject)) continue;
    if (/^[a-z]+(\([^)]*\))?!:/.test(subject) || /BREAKING CHANGE/.test(body)) return 3;
    if (/^feat(\([^)]*\))?:/.test(subject)) level = Math.max(level, 2);
    else if (/^fix(\([^)]*\))?:/.test(subject)) level = Math.max(level, 1);
  }
  return level;
}

export function nextVersion(base, level) {
  if (!level) return '';
  const [major, minor, patch] = base.split('.').map(Number);
  if (level === 3) return `${major + 1}.0.0`;
  if (level === 2) return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function main() {
  let tag = '';
  try {
    tag = git('describe', '--tags', '--abbrev=0', '--match', 'v*');
  } catch {
    tag = '';
  }
  const range = tag ? [`${tag}..HEAD`] : ['HEAD'];
  if (process.argv.includes('--notes')) {
    process.stdout.write(`${git('log', ...range, '--no-merges', '--format=- %s (%h)')}\n`);
    return;
  }
  const raw = git('log', ...range, '--no-merges', '--format=%s%x1f%b%x1e');
  const commits = raw.split('\x1e').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [subject, body = ''] = entry.split('\x1f');
    return { subject, body };
  });
  const base = tag ? tag.slice(1) : JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
  const version = nextVersion(base, bumpFor(commits));
  if (version) process.stdout.write(`${version}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
