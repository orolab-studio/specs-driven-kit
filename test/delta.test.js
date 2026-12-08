import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeSpec, parseDelta } from '../src/delta.js';

const base = `# health

### REQ-001 Health check

When a client calls, the service shall return ok.

**Acceptance:**
- AC-001: HTTP 200.
`;

test('ADDED appends a new requirement', () => {
  const delta = parseDelta(`# Delta: health

## ADDED Requirements

### REQ-002 Ready
While the database is up, the service shall report ready.

**Acceptance:**
- AC-002: body.ready is true.
`);
  const merged = mergeSpec('health', base, delta);
  assert.deepEqual(merged.errors, []);
  assert.match(merged.markdown, /REQ-001 Health check/);
  assert.match(merged.markdown, /REQ-002 Ready/);
  assert.match(merged.markdown, /report ready/);
});

test('MODIFIED replaces the block and REMOVED drops an id', () => {
  const delta = parseDelta(`## REMOVED Requirements

### REQ-001 Health check

## ADDED Requirements

### REQ-003 Ping
When a client calls ping, the service shall answer pong.

**Acceptance:**
- AC-003: body is pong.
`);
  const merged = mergeSpec('health', base, delta);
  assert.deepEqual(merged.errors, []);
  assert.doesNotMatch(merged.markdown, /REQ-001/);
  assert.match(merged.markdown, /REQ-003 Ping/);
});

test('MODIFIED of a missing id and ADDED duplicate fail', () => {
  const missing = mergeSpec('health', base, parseDelta(`## MODIFIED Requirements

### REQ-009 Missing
When x, the service shall y.

**Acceptance:**
- AC-009: z.
`));
  assert.ok(missing.errors.some((error) => error.includes('REQ-009')));
  assert.equal(missing.markdown, null);

  const duplicate = mergeSpec('health', base, parseDelta(`## ADDED Requirements

### REQ-001 Health check
When x, the service shall y.

**Acceptance:**
- AC-001: z.
`));
  assert.ok(duplicate.errors.some((error) => error.includes('already exists')));
});

test('a requirement outside delta sections is an error', () => {
  const parsed = parseDelta(`### REQ-001 Orphan
When x, the service shall y.

## ADDED Requirements
`);
  assert.ok(parsed.errors.some((error) => error.includes('outside')));
});
