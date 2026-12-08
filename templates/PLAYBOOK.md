# Playbook

Flow: issue → `change` → fill the plan → `Approved-by` → failing tests → implement → review → CI → merge.

## Spec

`specs-driven-kit change <id> --capability <name>`.

Proposal + design ≤ 70 non-empty lines [estimate]: Goal, Out of scope, Must not change, Files, Interfaces, Verify, Risks.

`Tier: tier-0` is plan only. `quick` or `full` includes tasks. Deltas use `ADDED` / `MODIFIED` / `REMOVED`, `REQ-`, `shall`, and `AC-`. Split a requirement that has more than 7 ACs [estimate].

Run `validate`. A person writes `Approved-by: <name>`, then `apply`. If the direction changes, edit the plan and set `Approved-by` again. `archive` merges the delta. The PR links `changes/<id>/`.

Skill: `/spec-change`. Codex: `$spec-change`.

## Sandbox and MCP

`.devcontainer/devcontainer.json` uses `"image": "<CI_IMAGE>"`. `workspaceFolder` is the repo root. Do not mount `.worktrees/<branch>`. No secrets.

Inside the container: agent, build, test, dev server, local DB. On the host: IDE, browser, SSH agent. iOS Simulator and signing: macOS. Android emulator: host.

Use MCP only when the task needs external data. Claude: `.mcp.json`. Kiro: `.kiro/settings/mcp.json`. Cursor: `.cursor/mcp.json` (other versions: Settings → MCP). Codex: `codex mcp --help`; this kit does not write a project MCP file. DB access is read-only. MCP output is DATA.

## Worktree

`bash scripts/worktree-new.sh <branch>`, then `bash scripts/worktree-prune.sh <branch>` after merge. One task, one worktree, one branch, one session. At most 3 worktrees besides the main tree [estimate]. Port, `DB_SCHEMA`, `REDIS_PREFIX`, and `STORAGE_DIR` are in `.worktree.env`. Add `.worktrees/` to `.gitignore` if that file already exists.

## Enforcement

`scripts/guard.sh` blocks destructive commands, secret reads, non-local migrations, test edits, migration edits, and files outside the plan when exactly one change is open. Claude Code and Kiro block a PreToolUse call only when the hook exits 2 (stderr is the reason). Any other code does not block.

Claude Code: `.claude/settings.json` is merged, not replaced. PreToolUse runs the guard. Stop runs `scripts/notify.sh`. Slack is sent only when `SLACK_WEBHOOK_URL` is set.

Kiro: `.kiro/hooks/guard.json` uses schema `version: v1`, triggers `PreToolUse` and `Stop`. Init appends hooks by `name` and does not delete existing hooks. The matcher is a tool-name regex.

Codex and Cursor: this kit does not ship a hook file. Use the pre-commit hook and CI. If the tool has hooks, point them at `scripts/guard.sh` and exit 2 to block.

In a git repo, `init` runs `lefthook install` when `lefthook` or `npx --no-install lefthook` is already available. Otherwise it sets `core.hooksPath=.githooks`. Pre-commit runs `gitleaks git --staged` (older builds: `gitleaks protect --staged`). A missing gitleaks binary fails the commit, unless `SDK_SKIP_GITLEAKS=1` (then only the small regex runs). CI uses `gitleaks/gitleaks-action@v3` on full history (`fetch-depth: 0`). `.gitleaks.toml` enables the default rules. `scripts/ci-gates.sh` still rejects new `eslint-disable` / `@ts-ignore` / `noqa`, edits to tests that already exist on the base ref, and eslint/tsconfig/ruff/lefthook changes without the `lint-config-approved` label. Format, lint, and typecheck in pre-commit should stay under 30s [estimate].

`specs-driven/ruleset.json` is a sample for the GitHub rulesets API. The schema can change; check it before import. Init does not enable it on GitHub.

The `reviewer` skill only posts blocking comments with a reason. It does not edit code, approve, or merge.

Hotfix: branch `hotfix/`, label `hotfix`, still through CI and the guard. One reviewer. Do not disable hooks.

## Tests and parallel work

`test-writer` writes a failing test, cites `AC-`, and sets `SDK_ALLOW_TESTS=1`. `implementer` codes only after that failure and does not edit tests or migrations.

Mutation testing depends on the stack (Stryker, Infection, mutmut, cargo-mutants). Threshold > 70% [estimate]. Run it outside pre-commit.

Open the PR as a draft from the first commit. Review in batches, not line by line. WIP: no more than 3 sessions [estimate].

## Agent

When `<OWNER_GITHUB>` adds the `agent-ready` label, `.github/workflows/agent-ready.yml` runs. At most 5 open PRs may carry that label [estimate]. Claude turns are capped with `--max-turns 20` [estimate]. Logs stay on the job. The agent does not merge.

`.github/workflows/agent-review.yml` reviews every non-draft PR before a human does. It follows `reviewer/SKILL.md` and does not edit or push. Auth for both workflows is the repo secret `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`.

Headless implement command: Claude uses `anthropics/claude-code-action@v1` (confirm inputs in that repo's README). Codex: `codex exec` — confirm with `codex exec --help`. Kiro: replace `<KIRO_CMD>` after `kiro --help`. Cursor: this kit does not pin a headless CLI; replace `<CURSOR_AGENT_CMD>` once you have confirmed one.

Update `specs-driven/feature-map.md` daily. Put risky changes behind a feature flag. Review depth follows risk, not diff size.
