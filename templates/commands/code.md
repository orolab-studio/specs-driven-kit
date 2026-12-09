---
description: Write the failing test, then implement the approved plan.
---
<!-- specs-driven-kit:managed -->

Slash: {{SLASH}}

1. If the plan is not approved, stop. An owner adds the `plan-approved` label on the draft PR.
2. Run `bash scripts/sdk phase tests`. Follow `{{SKILLS_DIR}}/test-writer/SKILL.md`. Stop until a human owner adds `tests-approved`.
3. Run `bash scripts/sdk phase clear`, then `bash scripts/sdk apply <id>`.
4. Follow `{{SKILLS_DIR}}/implementer/SKILL.md` and tick `tasks.md` as each task finishes.
