---
name: init
description: Reconcile an installed kit with the actual repo. Use when the user runs /sdk:init after setup, from owner decisions through verified sdk check.
---
<!-- specs-driven-kit:managed -->

# /sdk:init

Stay in the repository root. Do not run `sdk setup`, stage, unstage, commit, change
the hook/sandbox, publish, or change any GitHub setting. Do not start init while
a kit change is open. Keep one running report so the owner can resume the same
init after approvals.

1. **Discover.** Run `bash scripts/sdk phase init`, `bash scripts/sdk init --plan`,
   `bash scripts/sdk audit`, and `bash scripts/sdk check`. Inspect the root and
   package manifests, `packageManager`, lockfiles, `pnpm-workspace.yaml`, CI jobs,
   lint configs and matching source/test folders. Use existing paths only. Use
   the actual integration branch and required job names; never apply rulesets
   during init. Treat Claude's session worktrees separately from SDK worktrees.
2. **Decide together.** Show one short table of pending overlaps and level or
   component proposals. Default to preserving their existing CI, review workflow,
   hooks, PR template and CODEOWNERS. Compare choices, then wait for the human.
   Record only their answers with `bash scripts/sdk decide id=choice ...`.
   Keep L6 on unless the owner chooses to remove it: mention any missing web tests,
   package coverage or mutation command. For approved level reductions, show the
   files that would be deleted or kept from `init --plan` and use the printed
   owner-only approval command. Optional component removal and accepting a check
   exception also require the owner. Never record an acceptance just to get green.
3. **Apply.** Run `bash scripts/sdk init --apply`; it prints its plan first and
   reconciles recorded decisions without staging files or reinstalling hooks.
   For a non-standard canonical file that cannot be merged mechanically, show
   the smallest proposed diff for human review. CI needs full checkout history,
   Gitleaks and `bash scripts/ci-gates.sh test`; explain a Semgrep skip on
   self-hosted runners. Never alter executable configuration through raw Edit/Write
   in an attempt to work around a sandbox denial. If the client blocks a required
   protected write, show exactly which operation the owner needs to approve.
4. **Verify and fill.** Do not overwrite existing human-set values. For each blank
   or setup-marked value, discover the actual command from the package's scripts.
   For example, run
   `bash scripts/sdk init --verify 'TEST_CMD=pnpm --filter @example/base test'`
   then `bash scripts/sdk fill 'TEST_CMD=pnpm --filter @example/base test'` only
   if it passed. Verify format, lint, typecheck and build with their own gate;
   do not guess a formatter from a config file or install one. Format must be
   check-only. Leave failed/unsupported commands blank and report the reason. Clear a failed
   setup guess with `sdk fill 'KEY='`; never clear a human-set value.
   Fill `modules.web|backend|db|mobile` with confirmed directories only. Never
   fill the owner or a credential. Treat mutation and boundary as owner decisions.
5. **Document actual behavior.** Update only the managed block of instructions and
   the selected kit rules; preserve existing prose. Replace the unedited
   `REVIEW.md` sample with concise project rules derived from AGENTS/CLAUDE,
   CONTRIBUTING, lint config and source. Start with `bash scripts/sdk init --review`
   for reproducible source counts, then verify rule-specific matches. Group rules under Structure, Data, UI,
   and Code. Report the baseline count and search scope for every measured rule;
   mark new-code rules separately and list old hard-rule violations as follow-ups
   with file paths. Do not alter application code. Write baseline specs only for
   features you verified, then run `bash scripts/sdk map`.
6. **Check removed references.** Inspect `init --plan` output for tracked deleted
   commands or skills; also search the instructions, rules, agents and modes for
   the old command spellings and removed paths. Exclude worktrees, dependencies
   and application directories. Fix references only in eligible managed docs;
   propose a diff for user-owned files rather than overwriting them. List
   orphaned skills for the owner to review, without removing them.
7. **Finish.** Run `bash scripts/sdk init --finish` (runs `sdk check`). Resolve
   fixable MISS and repeat. For a genuine owner-approved non-security exception,
   record it with the supported owner command and a reason. A removed item is
   a SKIP, not an unexplained MISS. If a real failure remains, say what blocks
   it; do not say setup is ready. On success the CLI closes the init phase. If
   the session is abandoned, clear it with `bash scripts/sdk phase clear`.

Report what was filled, overwritten guesses, decisions, removals, accepted MISS
and follow-ups. Leave the Git index exactly as it was. End with:
“Review the diff, then `git add -A` and commit using the repo's commit format.
Next: `/sdk:new <id>`.”
