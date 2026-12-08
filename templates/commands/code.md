---
description: Write the failing test, then implement the approved plan.
---
<!-- specs-driven-kit:managed -->

Slash: {{SLASH}}

Run `bash scripts/sdk phase clear`.

1. If the plan is not approved, stop. An owner adds the `plan-approved` label on the draft PR.
2. Follow `skills/test-writer/SKILL.md`. Stop until a human owner adds `tests-approved`.
3. Run `bash scripts/sdk apply <id>`.
4. Follow `skills/implementer/SKILL.md` and tick `tasks.md` as each task finishes.
