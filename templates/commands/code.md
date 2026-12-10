---
description: Write the failing test, then implement the approved plan.
---
<!-- specs-driven-kit:managed -->

Slash: {{SLASH}}

1. If the plan is not approved, stop. An owner adds the `plan-approved` label on the draft PR.
2. Level 5 or more (`level:` in `specs-driven/config.yaml`; missing means 8): run `bash scripts/sdk phase tests`, follow `{{SKILLS_DIR}}/test-writer/SKILL.md`, and stop until a human owner adds `tests-approved`. Below level 5: write the test with the code, no stop.
3. Run `bash scripts/sdk phase clear`, then `bash scripts/sdk apply <id>`.
4. Follow `{{SKILLS_DIR}}/implementer/SKILL.md` and tick `tasks.md` as each task finishes.
