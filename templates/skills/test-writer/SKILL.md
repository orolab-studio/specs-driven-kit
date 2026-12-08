---
name: test-writer
description: Write a failing test first, and cite the AC- id for the change. Use when Tier is quick or full and the requirement has no test yet. Do not implement production code. Do not use for Tier tier-0.
---
<!-- specs-driven-kit:managed -->

# test-writer

1. Read the delta. Each test names the `AC-` id it proves.
2. Set `SDK_ALLOW_TESTS=1` and add a new test file. Do not edit tests that already exist on the main branch.
3. Run `<TEST_CMD>` and confirm it fails because the behavior is missing.
4. Stop. Do not write production code.
