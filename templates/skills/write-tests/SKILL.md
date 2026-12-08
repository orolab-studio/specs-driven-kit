---
name: write-tests
description: Add or update a test for a behavior that just changed. Use when a test, a failing spec, or a bug repro is needed. Do not use it to add an endpoint, migration, or screen that no test has asked for yet.
---
<!-- specs-driven-kit:managed -->

# write-tests

1. Read `<TEST_CMD>` in the instruction file. Do not invent a runner.
2. One test, one behavior. The name states what the user sees.
3. Run that test, watch it fail because the behavior is missing, then make it pass.
4. Do not change production code beyond what the test requires.

Examples, only if the repo already uses that stack:

- JS/TS: `npm test -- health.test.js`
- Go: `go test ./apps/api/ -run TestHealth`
- Mobile: `flutter test test/health_test.dart` or `npm test` for React Native unit tests
