---
name: fix
description: Fix a proven bug, or land a hotfix when it cannot wait. Use when behavior is wrong. Do not use it to add a feature or to rewrite a module.
---
<!-- specs-driven-kit:managed -->

# fix

1. Run `bash scripts/sdk fix "<bug>"` (`--files a,b` if known, `--hotfix` if production cannot wait). It prints up to 3 `REQ  capability  title  (reason)` lines and opens a tier-0 change.
2. Show those lines and ask the user once: "Origin REQ-x, right?". If another line is right, rerun with `--req REQ-x`. Read only that output: never whole spec files or `feature-map.md`.
3. Follow the `test-writer` skill for one new failing repro. Do not edit an existing test.
4. Add the files you change to `## Files` in the change's `design.md`. Make the smallest fix that passes the repro. No refactor.
5. Run `bash scripts/sdk check`, then stop.

Hotfix: branch `hotfix/<id>` (the command prints it), label the PR `hotfix`, one reviewer, do not skip the guard. Open a follow-up spec within 1 day and put its change id in the proposal's `Follow-up:` line; `sdk check` warns until it is there.
