import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const installCommand = /^(## Install[ \t]*\r?\n\r?\n```bash[ \t]*\r?\nnpx @orolab\/specs-driven-kit@)[^\s]+([ \t]*\r?\n```[ \t]*\r?$)/gm;

export function pinInstallVersion(readme, version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)) {
    throw new Error('Expected a package version in package.json.');
  }
  if ([...readme.matchAll(installCommand)].length !== 1) {
    throw new Error('Expected one fenced npx install command under "## Install" in README.md.');
  }
  return readme.replace(installCommand, (_, prefix, suffix) => prefix + version + suffix);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = new URL('../package.json', import.meta.url);
  const readme = new URL('../README.md', import.meta.url);
  const { version } = JSON.parse(readFileSync(manifest, 'utf8'));
  const before = readFileSync(readme, 'utf8');
  const after = pinInstallVersion(before, version);
  if (before !== after) writeFileSync(readme, after);
}
