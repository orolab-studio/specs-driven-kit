import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'templates/scripts/review-cap.sh');
const bin = path.join(root, 'bin/specs-driven-kit.js');

function fakeGh(dir) {
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  const comments = path.join(dir, 'comments.txt');
  const log = path.join(dir, 'gh.log');
  fs.writeFileSync(comments, '');
  fs.writeFileSync(log, '');
  fs.writeFileSync(
    path.join(binDir, 'gh'),
    `#!/bin/sh
comments="\$GH_COMMENTS"
log="\$GH_LOG"
if [ "$1" = api ]; then
  case "$*" in
    *collaborators/shinz*) printf '%s\\n' write ;;
    *collaborators/*) printf '%s\\n' read ;;
    *comments*) cat "$comments" ;;
  esac
  exit 0
fi
if [ "$1" = pr ] && [ "$2" = comment ]; then
  prev=""
  body=""
  for arg in "$@"; do
    if [ "$prev" = --body ]; then body="$arg"; fi
    prev="$arg"
  done
  printf '%s\\n' "$body" >> "$comments"
  printf '%s\\n' "$body" >> "$log"
  exit 0
fi
exit 1
`,
  );
  fs.chmodSync(path.join(binDir, 'gh'), 0o755);
  return { binDir, comments, log };
}

function runCap(dir, env) {
  return spawnSync('bash', [script], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      // Actions sets GITHUB_OUTPUT; clear it so review-cap.sh prints to stdout.
      GITHUB_OUTPUT: '',
      PATH: `${dir}/bin:${process.env.PATH}`,
      GH_COMMENTS: path.join(dir, 'comments.txt'),
      GH_LOG: path.join(dir, 'gh.log'),
      GITHUB_REPOSITORY: 'acme/app',
      PR: '7',
      REVIEW_LABEL: 'claude-review',
      MENTION: 'claude',
      ...env,
    },
  });
}

test('automatic review stops at the cap and posts the skip comment once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  fakeGh(dir);
  fs.writeFileSync(path.join(dir, 'comments.txt'), '<!-- sdk-review-run -->\n<!-- sdk-review-run -->\n<!-- sdk-review-run -->\n');
  fs.mkdirSync(path.join(dir, 'specs-driven'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'review:\n  maxAutoRuns: 3\n');
  const first = runCap(dir, { EVENT_NAME: 'pull_request', EVENT_ACTION: 'synchronize' });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /run=false/);
  assert.match(first.stdout, /mode=auto/);
  assert.match(fs.readFileSync(path.join(dir, 'gh.log'), 'utf8'), /auto review limit reached \(3\)/);
  const second = runCap(dir, { EVENT_NAME: 'pull_request', EVENT_ACTION: 'synchronize' });
  assert.match(second.stdout, /run=false/);
  assert.equal(fs.readFileSync(path.join(dir, 'gh.log'), 'utf8').match(/auto review limit reached/g).length, 1);
});

test('manual label, comment, and workflow_dispatch bypass the cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  fakeGh(dir);
  fs.writeFileSync(path.join(dir, 'comments.txt'), '<!-- sdk-review-run -->\n'.repeat(3));
  const label = runCap(dir, { EVENT_NAME: 'pull_request', EVENT_ACTION: 'labeled', LABEL_NAME: 'claude-review' });
  assert.match(label.stdout, /run=true/);
  assert.match(label.stdout, /mode=manual/);
  const comment = runCap(dir, {
    EVENT_NAME: 'issue_comment',
    COMMENT_BODY: 'please @claude review',
    SENDER: 'shinz',
  });
  assert.match(comment.stdout, /run=true/);
  assert.match(comment.stdout, /mode=manual/);
  const reader = runCap(dir, {
    EVENT_NAME: 'issue_comment',
    COMMENT_BODY: '@claude review',
    SENDER: 'ada',
  });
  assert.match(reader.stdout, /run=false/);
  const dispatched = runCap(dir, { EVENT_NAME: 'workflow_dispatch' });
  assert.match(dispatched.stdout, /run=true/);
  assert.match(dispatched.stdout, /mode=manual/);
  assert.equal(fs.readFileSync(path.join(dir, 'gh.log'), 'utf8'), '');
});

test('a lower maxAutoRuns is read from config and record posts the marker only for auto', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  fakeGh(dir);
  fs.mkdirSync(path.join(dir, 'specs-driven'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'specs-driven/config.yaml'), 'review:\n  maxAutoRuns: 1\n');
  fs.writeFileSync(path.join(dir, 'comments.txt'), '<!-- sdk-review-run -->\n');
  const blocked = runCap(dir, { EVENT_NAME: 'pull_request', EVENT_ACTION: 'opened' });
  assert.match(blocked.stdout, /run=false/);
  assert.match(blocked.stdout, /cap=1/);
  fs.writeFileSync(path.join(dir, 'comments.txt'), '');
  const recorded = spawnSync('bash', [script, 'record'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      // Actions sets GITHUB_OUTPUT; clear it so review-cap.sh prints to stdout.
      GITHUB_OUTPUT: '',
      PATH: `${dir}/bin:${process.env.PATH}`,
      GH_COMMENTS: path.join(dir, 'comments.txt'),
      GH_LOG: path.join(dir, 'gh.log'),
      GITHUB_REPOSITORY: 'acme/app',
      PR: '7',
      EVENT_NAME: 'pull_request',
      EVENT_ACTION: 'opened',
    },
  });
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.match(fs.readFileSync(path.join(dir, 'comments.txt'), 'utf8'), /<!-- sdk-review-run -->/);
});

test('generated review workflow keeps automatic triggers and adds manual bypasses', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-wf-'));
  const setup = spawnSync(process.execPath, [bin, 'init', '--yes', '--tool', 'claude', '--areas', 'web', '--levels', '1,2,3,4,5,6,7,8', '--dir', dir], {
    encoding: 'utf8',
  });
  assert.equal(setup.status, 0, setup.stderr);
  const review = fs.readFileSync(path.join(dir, '.github/workflows/agent-review.yml'), 'utf8');
  assert.match(review, /opened, synchronize, ready_for_review, labeled/);
  assert.match(review, /claude-review/);
  assert.match(review, /@claude review/);
  assert.match(review, /workflow_dispatch/);
  assert.match(review, /pr_number:/);
  assert.match(review, /--max-turns 20/);
  assert.match(review, /--max-budget-usd 5/);
  assert.match(review, /review-cap\.sh/);
  assert.match(review, /--remove-label claude-review/);
  assert.match(review, /draft == false/);
  assert.match(fs.readFileSync(path.join(dir, 'specs-driven/config.yaml'), 'utf8'), /maxAutoRuns: 3/);
  const codex = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-wf-'));
  assert.equal(
    spawnSync(process.execPath, [bin, 'init', '--yes', '--tool', 'codex', '--areas', 'web', '--levels', '1,2,3,4,5,6,7,8', '--dir', codex], { encoding: 'utf8' }).status,
    0,
  );
  const codexReview = fs.readFileSync(path.join(codex, '.github/workflows/agent-review.yml'), 'utf8');
  assert.match(codexReview, /codex-review/);
  assert.match(codexReview, /@codex review/);
  assert.match(codexReview, /workflow_dispatch/);
});
