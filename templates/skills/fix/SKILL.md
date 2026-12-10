---
name: fix
description: Use whenever the user reports broken behavior in plain chat, in any language (a bug report, an error, a stack trace, "X doesn't work"), or types /sdk:fix. Fixes it with a repro test and a minimal change, or lands a hotfix. Not for new features or rewrites.
---
<!-- specs-driven-kit:managed -->

# fix

1. Turn the chat into one command. Summary: one short line in the language of `specs-driven/specs` (usually English). `--files` only from what you already have: paths in a stack trace, files the user named, files you already opened. Never search the repo to fill flags. `--hotfix` only if production is down.
   - Plain: `bash scripts/sdk fix "<summary>" [--files a,b]`
   - With a stack trace: `bash scripts/sdk fix - <<'EOF'` then the summary line, the trace lines, `EOF`. Paths in the trace are picked up.
2. Read only its output (at most 3 `REQ  capability  title  (reason)` lines). Never read whole spec files or `feature-map.md`.
   - Speak in plain words in the user's language. Do not mention the command, flags or reasons.
   - One line, or the first has `ac` or `file` in its reason and the others do not: say e.g. "This looks like a bug in REQ-x, <title>. I'll fix it there unless you say otherwise." and go on.
   - Otherwise name the candidates (at most 3) in plain words and ask one question, e.g. "Is this the refund window (REQ-x) or the charge retry (REQ-y)?" If it is another one, rerun the same command with `--req REQ-y`.
   - No line: say it is not tied to an existing requirement and go on.
3. Follow the `test-writer` skill for one new failing repro. Do not edit an existing test.
4. Make the smallest fix that passes the repro. No refactor. Edit code right away: a small fix needs no `plan-approved`; the PR review is its approval. The guard adds each file you touch to `## Files` in `design.md`. Do not edit `Kind:`, `Tier:` or `Risk:`.
   - Blocked with "CI, lint, or kit files", or a spec needs to change: tell the user in one line that this part needs an owner's `plan-approved`, and stop.
5. Run `bash scripts/sdk check`, then stop.

Hotfix: branch `hotfix/<id>` (the command prints it), label the PR `hotfix`, one reviewer, do not skip the guard. Open a follow-up spec within 1 day and put its change id in the proposal's `Follow-up:` line; `sdk check` warns until it is there.
