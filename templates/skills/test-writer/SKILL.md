---
name: test-writer
description: Write one failing test for a behavior or an AC- id. Use when a test, a failing spec, or a bug repro is needed. Do not implement production code.
---
<!-- specs-driven-kit:managed -->

# test-writer

1. Read the test command in `scripts/commands.env`. Do not invent a runner.
2. Add one new test file for one behavior. Cite `AC-<id>-001` in the test name or describe.
3. Do not edit a test that already exists, and do not set `SDK_ALLOW_TESTS`.
4. Run the test and confirm it fails because the behavior is missing. At level 5 or more (`level:` in `specs-driven/config.yaml`; missing means 8), stop: a human adds the `tests-approved` label before implementation edits those tests.
