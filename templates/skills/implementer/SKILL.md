---
name: implementer
description: Implement tasks.md after the new test fails and the plan is approved. Use when /sdk:code reaches the code step or the user asks to implement an approved change. Do not edit tests, migrations, or files outside the design. Do not use this to write the plan.
---
<!-- specs-driven-kit:managed -->

# implementer

1. `bash scripts/sdk apply <id>` must succeed. If it does not, stop.
2. Edit only paths listed in `design.md`. Globs and directories in that list are in scope.
3. Do not set `SDK_ALLOW_TESTS` or `SDK_ALLOW_MIGRATIONS`. Do not edit tests or migrations.
4. Mark each finished item in `tasks.md` as `- [x]`.
5. Run the test command until it is green. Do not claim done while it is red.
