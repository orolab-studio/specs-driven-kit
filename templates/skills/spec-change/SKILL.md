---
name: spec-change
description: Create or fill a change (proposal, design, tasks, spec delta) before editing many files. Use when the user says plan, propose, or new. Do not write tests, migrations, endpoints, or screens. Do not write code before the plan is approved.
---
<!-- specs-driven-kit:managed -->

# spec-change

1. Run `bash scripts/sdk change <id> --capability <name>` if the folder does not exist.
2. Fill the proposal and the design. Keep both within 70 non-empty lines. Set `Tier` and `Risk: low|med|high`.
3. `Tier: tier-0` stops at the plan. `quick` or `full`: tasks plus a delta with `REQ-`, `shall`, a trigger (`when`, `if`, `while`, `where`), and `AC-<id>-001`.
4. A med or high risk requirement needs `Flag: <name>` or `Flag: none`.
5. Run `bash scripts/sdk validate <id>`.
6. Stop. An owner adds the `plan-approved` label. Do not write `Approved-by`.
