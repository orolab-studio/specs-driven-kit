---
name: test-writer
description: Write one failing test for a behavior or an AC- id. Use when a test, a failing spec, or a bug repro is needed. Do not implement production code. Do not use it to add an endpoint, migration, or screen.
---
<!-- specs-driven-kit:managed -->

# test-writer

1. Read `<TEST_CMD>` in the instruction file. Do not invent a runner.
2. Add one new test file for one behavior. The name states what the user sees. Cite the `AC-` id when the change has one.
3. Do not edit a test that already exists, and do not set `SDK_ALLOW_TESTS`. The agent shell ignores that variable. CI allows a deletion only when a human adds the `tests-approved` label.
4. Run the test and confirm it fails because the behavior is missing. Stop. Do not write production code.

Examples, only if the repo already uses that stack:

- JS/TS: `npm test -- health.test.js`
- Go: `go test ./apps/api/ -run TestHealth`
- Mobile: `flutter test test/health_test.dart` or `npm test` for React Native unit tests
