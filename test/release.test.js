import assert from 'node:assert/strict';
import test from 'node:test';
import { bumpFor, nextVersion } from '../scripts/next-version.mjs';

const c = (subject, body = '') => ({ subject, body });

test('next version follows conventional commits', () => {
  assert.equal(nextVersion('1.2.3', bumpFor([c('docs: x'), c('chore: y')])), '');
  assert.equal(nextVersion('1.2.3', bumpFor([c('fix: a'), c('docs: b')])), '1.2.4');
  assert.equal(nextVersion('1.2.3', bumpFor([c('fix(cli): a'), c('feat: b')])), '1.3.0');
  assert.equal(nextVersion('1.2.3', bumpFor([c('feat!: drop node 16')])), '2.0.0');
  assert.equal(nextVersion('1.2.3', bumpFor([c('fix: a', 'BREAKING CHANGE: flags renamed')])), '2.0.0');
  assert.equal(nextVersion('1.2.3', bumpFor([c('chore(release): v1.2.3 [skip ci]')])), '');
});
