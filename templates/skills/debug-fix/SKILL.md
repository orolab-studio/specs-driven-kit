---
name: debug-fix
description: Fix a bug by reproducing it with a failing test first. Use when behavior is wrong and the cause is not proven yet. Do not edit tests beyond the new repro.
---
<!-- specs-driven-kit:managed -->

# debug-fix

1. Add one failing test that shows the bug. Do not edit an existing test.
2. Write the root cause in one sentence.
3. Change only the code that makes that test pass.
4. Stop. Do not refactor around the fix.
