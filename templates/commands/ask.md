---
description: Read-only thinking partner. No file edits.
argument-hint: "[question]"
allowed-tools: Read Grep Glob Bash(git status *) Bash(git diff *) Bash(git log *)
---
<!-- specs-driven-kit:managed -->

Slash: {{SLASH}}

Run `bash scripts/sdk phase ask` first. The guard reads `.sdk/phase`.

Investigate the code and the specs. Compare options. Do not edit files and do not run write tools.

Scratch notes, if you must keep one, go only under `specs-driven/changes/_scratch/`. Set `SDK_PHASE=ask` so the guard blocks every other write.
