---
description: Plan a change, then stop for owner approval.
argument-hint: "[change-id or idea]"
---
<!-- specs-driven-kit:managed -->

Slash: {{SLASH}}

Run `bash scripts/sdk phase clear`.
Follow `{{SKILLS_DIR}}/spec-change/SKILL.md`. Pass the id and optional capability from the user.
Run `bash scripts/sdk validate <id>`.
Run `bash scripts/sdk draft <id>` to push the plan and open a draft PR.
Stop. An owner adds the `plan-approved` label on that PR. Do not write `Approved-by` and do not write code.
