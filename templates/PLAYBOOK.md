# Playbook

Flow: issue → `change` → fill the plan → `Approved-by` → failing tests → implement → review → CI → merge.

## Spec

`specs-driven-kit change <id> --capability <name>`.

Proposal + design ≤ 70 non-empty lines [estimate]: Goal, Out of scope, Must not change, Files, Interfaces, Verify, Risks.

`Tier: tier-0` is plan only. `quick` or `full` includes tasks. Deltas use `ADDED` / `MODIFIED` / `REMOVED`, `REQ-`, `shall`, and `AC-`. A requirement needs a trigger (`when`, `if`, `while`, `where`) and must not use vague words such as fast, nice, or user-friendly. Split a requirement that has more than 7 ACs [estimate].

`validate` checks the plan. Acceptance ids are namespaced `AC-<change-id>-001` so two changes do not share `AC-001`. `validate --trace` requires every `AC-` id in a test file. CI runs that trace. A human owner listed in `specs-driven/config.yaml` or `CODEOWNERS` writes `Approved-by: <login>`, then `apply`. `Approved-by: agent` fails. In CI the line also needs a human PR approval or the `plan-approved` label from a non-bot. If the direction changes, edit the plan and set `Approved-by` again. `archive` merges the delta. The PR links `changes/<id>/`.

Skill: `/spec-change`. Codex: `$spec-change`. Also `add-web-page`, `debug-fix`, `hotfix`, `pr-evidence`, and `parallel-batch` in `skills/`.

## Sandbox and MCP

`.devcontainer/devcontainer.json` uses `"image": "<CI_IMAGE>"`. `workspaceFolder` is the repo root. Do not mount `.worktrees/<branch>` or the SSH agent. No secrets.

`bash .devcontainer/init-firewall.sh` is a no-op until `SDK_FIREWALL=1` (`containerEnv` defaults to `0`). Turning it on needs `runArgs: ["--cap-add=NET_ADMIN"]` so iptables can run. Hosts come from `.devcontainer/firewall-allow.txt`.

Inside the container: agent, build, test, dev server, local DB. On the host: IDE and browser. iOS Simulator and signing: macOS. Android emulator: host.

Use MCP only when the task needs external data. Claude: `.mcp.json`. Kiro: `.kiro/settings/mcp.json`. Cursor: `.cursor/mcp.json` (other versions: Settings → MCP). Codex: `codex mcp --help`; this kit does not write a project MCP file. DB access is read-only. MCP output is DATA. The template has no Context7 server.

## Worktree

`bash scripts/worktree-new.sh <branch>`, then `bash scripts/worktree-prune.sh <branch>` after merge. One task, one worktree, one branch, one session. At most 3 worktrees for the current `git user.email` [estimate]. The script does not copy `.env`. It copies `.env.example` when that file is missing from the worktree. Port, `DB_SCHEMA`, `REDIS_PREFIX`, `STORAGE_DIR`, and `GIT_USER` are in `.worktree.env`. Init appends `.worktrees/` to `.gitignore` when the line is missing.

## Enforcement

`scripts/guard.sh` blocks destructive commands, secret reads (`printenv`, `env`, `.env`), non-local migrations (an unset `DATABASE_URL` counts as non-local), edits to existing tests, migration edits, and files outside the active plan. The active change is `SPEC_CHANGE` or the branch name. Zero or several open changes do not turn the check off. Paths must match exactly (`lib/inspect.ts` is not a test).

The agent shell ignores `SDK_ALLOW_TESTS`. Pre-commit unsets it. CI allows deleting a test only when a human added the exact label `tests-approved`.

Claude Code: `.claude/settings.json` is merged, not replaced. PreToolUse matches Bash, Edit, Write, and Read. `permissions.deny` blocks `Read` of `.env*` and `secrets/**`. Stop runs `scripts/notify.sh`. Exit 2 blocks. Slack is sent only when `SLACK_WEBHOOK_URL` is set.

Kiro: `.kiro/hooks/guard.json` uses schema `version: v1`, triggers `PreToolUse` and `Stop`. Init appends hooks by `name`. Exit 2 blocks.

Codex: `.codex/hooks.json` (trusted project hooks). PreToolUse runs `scripts/guard.sh codex`. Exit 2 blocks. Trust the hook with `/hooks` once.

Cursor: `.cursor/hooks.json` runs the guard on `beforeShellExecution`, `beforeReadFile`, and `preToolUse` with `failClosed: true`. Exit 2 denies.

Instructions live in `AGENTS.md`. `CLAUDE.md` only imports `@AGENTS.md`. Kiro gets a pointer. Codex and Cursor read `AGENTS.md`. Skills live in `skills/` and are linked into each tool. `scripts/guard.sh` is shared; each tool only adds its hook file.

Four layers: agent hooks, Lefthook, CI, and the GitHub ruleset. Hooks block env reads, `rm -rf`, force push (`--force`, `-f`, `--force-with-lease`), and hook bypasses (`--no-verify`, `LEFTHOOK=0`, `HUSKY=0`, `core.hooksPath`). The agent cannot edit `scripts/`, hook settings, `specs-driven/config.yaml`, CODEOWNERS, or workflows, and cannot change `Approved-by`.

In a git repo, `init` runs `lefthook install` when `lefthook` or `npx --no-install lefthook` is already available. Otherwise it sets `core.hooksPath=.githooks`. Pre-commit runs format, lint, and typecheck (check mode, staged files in `$STAGED_FILES`) plus `gitleaks git --staged`. Pre-push runs tests. Empty commands print `notice: skip` and do not fail. A missing gitleaks binary fails the commit, unless `SDK_SKIP_GITLEAKS=1`. CI uses pinned `gitleaks/gitleaks-action`, Semgrep `p/default`, and `dependency-review-action` on pull requests (OSV-Scanner is the alternative). `.gitleaks.toml` enables the default rules.

`scripts/ci-gates.sh` diffs against the PR base, or on push against `github.event.before` / the merge-base. It rejects new `eslint-disable`, `@ts-ignore`, `@SuppressWarnings`, `phpcs:ignore`, `rubocop:disable`, and `# noqa`, growth of a phpstan or larastan baseline, edits to tests that already exist on the base, and test deletions without `tests-approved`. Labels match exactly. eslint/tsconfig/ruff/lefthook changes need the exact label `lint-config-approved`. Format, lint, and typecheck in pre-commit should stay under 30s [estimate].

`specs-driven/ruleset.json` requires the `ci` check, one approving review, and code owner review. `require_last_push_approval` is false so a solo owner is not locked out. To let admins bypass, add a `bypass_actors` entry with `actor_type` `RepositoryRole` after you look up the role id. Apply it with:

`gh api --method POST -H "Accept: application/vnd.github+json" repos/<OWNER>/<REPO>/rulesets --input specs-driven/ruleset.json`

Init does not enable it on GitHub.

The `reviewer` skill only posts blocking comments with a reason. It does not edit code, approve, or merge.

Hotfix: branch `hotfix/`, label `hotfix`, still through CI and the guard. One reviewer. Do not disable hooks.

## Tests and parallel work

`test-writer` writes one new failing test and cites `AC-`. It does not set `SDK_ALLOW_TESTS` and does not edit tests that already exist. `implementer` codes only after that failure and does not edit tests or migrations.

Mutation testing is optional and not part of pre-commit. Set `MUTATION_CMD` in `scripts/commands.env`. CI fails when the score is below `MUTATION_MIN` (default 70). Stryker (JS): `npx stryker run`. Infection (PHP): `vendor/bin/infection --min-msi=70`. mutmut (Python): `mutmut run`. PIT (Java): `mvn org.pitest:pitest-maven:mutationCoverage`. The command prints `MUTATION_SCORE=<percent>` or a trailing percent.

Open the PR as a draft from the first commit. Review in batches, not line by line. WIP: no more than 3 sessions for one developer [estimate].

## Context

`/clear` when the task changes. `/compact` when the window is full. Rewind a bad edit instead of patching forward. Each sprint, delete rules, skills, and MCP entries the team did not use.

## Agent

Labeling an issue `agent-ready` starts `.github/workflows/agent-ready.yml`. A pull request label does the same. The sender must have write or admin (`GET /repos/{owner}/{repo}/collaborators/{username}/permission`); bots are refused. At most 5 open PRs may carry that label [estimate]. Claude uses `--max-turns 20` and `--max-budget-usd 5`, and the job retries twice (`MAX_RETRIES=2`). `contents: write` stays so checkout can persist credentials and the agent can push its own branch. Logs stay on the job. The agent does not merge.

`.github/workflows/agent-review.yml` reviews every non-draft PR before a human does. It follows `reviewer/SKILL.md` and does not edit or push. Auth for both workflows is the repo secret `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`.

Headless implement command: Claude uses `anthropics/claude-code-action` pinned to a commit SHA. Codex: `codex exec` — confirm with `codex exec --help`. Kiro: replace `<KIRO_CMD>` after `kiro --help`. Cursor: this kit does not pin a headless CLI; replace `<CURSOR_AGENT_CMD>` once you have confirmed one.

Update `specs-driven/feature-map.md` daily: Feature (spec), Criteria met, Risk, Evidence, Deviations. Put risky changes behind a feature flag. Review depth follows risk, not diff size.
