---
name: implementer
description: Implement tasks.md after tests fail and the proposal has Approved-by. Do not edit tests, migrations, or files outside the design. Do not use this to write the plan.
---
<!-- specs-driven-kit:managed -->

# implementer

1. `specs-driven-kit validate <id>` and `apply <id>` must succeed.
2. Edit only paths listed in `design.md`.
3. Do not set `SDK_ALLOW_TESTS` or `SDK_ALLOW_MIGRATIONS`.
4. Run `<TEST_CMD>` until it is green. Do not claim done while it is red.
