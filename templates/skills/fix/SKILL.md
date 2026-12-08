---
name: fix
description: Fix a proven bug, or land a hotfix when it cannot wait. Use when behavior is wrong. Do not use it to add a feature or to rewrite a module.
---
<!-- specs-driven-kit:managed -->

# fix

1. Follow `skills/test-writer/SKILL.md` for one new failing repro. Do not edit an existing test.
2. Write the root cause in one sentence, then change only the code that makes that test pass.
3. Stop. Do not refactor around the fix.

Hotfix mode, when production cannot wait for a full spec: branch `hotfix/<id>`, label the PR `hotfix`, and keep the diff to the broken path. CI runs the fast lane (gitleaks, format, lint, test, diff gates). Do not skip the guard. One reviewer. Open a follow-up spec within 1 day and link it.
