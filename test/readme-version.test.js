import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pinInstallVersion } from '../scripts/sync-readme-version.mjs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('README install command is pinned to the package version', () => {
  assert.equal(pinInstallVersion(readme, version), readme);
});

test('release pin updates the install command without changing other CLI examples', () => {
  const current = 'npx @orolab/specs-driven-kit@' + version;
  const nextVersion = version === '99.1.2' ? '99.1.3' : '99.1.2';
  const next = 'npx @orolab/specs-driven-kit@' + nextVersion;
  const updated = pinInstallVersion(readme, nextVersion);
  assert.equal(updated, readme.replace(current, next));
  assert.notEqual(updated, readme);
  assert.equal(pinInstallVersion(updated, nextVersion), updated);
});

test('release pin rejects missing or duplicate install sections', () => {
  assert.throws(() => pinInstallVersion('## Usage\n', version), /Expected one fenced npx install command/);
  assert.throws(() => pinInstallVersion(readme + '\n' + readme, version), /Expected one fenced npx install command/);
});
