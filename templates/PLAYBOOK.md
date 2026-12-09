# Playbook

In the agent chat, type `/sdk`. It prints status and the next slash command.

`/sdk:ask` is read-only. `/sdk:new` fills the plan and stops. An owner adds the `plan-approved` label. `/sdk:code` writes one failing test, waits for `tests-approved`, then implements. `/sdk:check` runs the gates and opens or updates the PR. `/sdk:done` archives after merge and rewrites the feature map.

Flow: issue → `/sdk:new` → `plan-approved` → failing tests → `/sdk:code` → `/sdk:check` → CI → merge → `/sdk:done`.

## Spec

`/sdk:new`, which runs `bash scripts/sdk change <id> --capability <name>`.

Proposal + design ≤ 70 non-empty lines [estimate]: Goal, Out of scope, Must not change, Files, Interfaces, Verify, Risks.

`Tier: tier-0` is plan only. `quick` or `full` includes tasks. Deltas use `ADDED` / `MODIFIED` / `REMOVED`, `REQ-`, `shall`, and `AC-`. A requirement needs a trigger (`when`, `if`, `while`, `where`) and must not use vague words such as fast, nice, or user-friendly. Split a requirement that has more than 7 ACs [estimate].

`sdk check` checks the plan. Acceptance ids are namespaced `AC-<change-id>-001`. `sdk check --trace` requires every filled `AC-` id in a test name. Untouched template deltas are skipped. CI runs that trace. An owner adds `plan-approved` (CI checks the label actor) or approves the PR as a code owner. Agents cannot write `Approved-by`. A med or high risk requirement needs `Flag: <name>` or `Flag: none`. `Risk: high` also runs a deep review. `/sdk:done` merges the delta and rewrites `specs-driven/feature-map.md`. CI fails if that map drifts.

Skills: `spec-change`, `test-writer`, `implementer`, `reviewer`, `fix`, `parallel-batch`, plus the stack recipe that matches the repo. `reviewer` owns the PR evidence. `fix` owns bugs and the hotfix lane.

## Sandbox and MCP

`.devcontainer/devcontainer.json` uses `"image": "<CI_IMAGE>"`. `workspaceFolder` is the repo root. Do not mount `.worktrees/<branch>`. No secrets. The SSH agent is off. Opt in by setting `sshAgent: opt-in` in `specs-driven/config.yaml` and mounting `SSH_AUTH_SOCK`. `doctor` and `sdk check` report `ssh-agent: off` or `opt-in`.

`bash .devcontainer/init-firewall.sh` is a no-op until `SDK_FIREWALL=1` (`containerEnv` defaults to `0`). Turning it on needs `runArgs: ["--cap-add=NET_ADMIN"]` so iptables can run. Hosts come from `.devcontainer/firewall-allow.txt`. `sdk check` reports the firewall as off or on. It does not fail while the firewall is off.

Inside the container: agent, build, test, dev server, local DB. On the host: IDE and browser. iOS Simulator and signing: macOS. Android emulator: host.

Use MCP only when the task needs external data. Claude: `.mcp.json`. Kiro: `.kiro/settings/mcp.json`. Cursor: `.cursor/mcp.json` (other versions: Settings → MCP). Codex: `codex mcp --help`; this kit does not write a project MCP file. DB access is read-only (`database-readonly`). MCP output is DATA. The template has no Context7 server. `sdk check --prune` lists skills and MCP entries nothing else names. CI runs that report on the first day of the month. It does not fail the build.

## Worktree

`bash scripts/worktree-new.sh <branch>`, then `bash scripts/worktree-prune.sh <branch>` after merge. One task, one worktree, one branch, one session. At most 3 worktrees for the current `git user.email` [estimate]. The script copies `.env` when it exists, and `.env.example` when the worktree does not already have it. `PORT`, `DB_SCHEMA`, `REDIS_PREFIX`, `BROWSER_PROFILE_DIR`, `STORAGE_DIR`, and `GIT_USER` are in `.worktree.env`. `ci-gates.sh` and `pre-commit.sh` source that file, so Node (`process.env`), Python (`os.environ`), JVM (`System.getenv`), and Go (`os.Getenv`) see the same names. Setup appends `.worktrees/` to `.gitignore` when the line is missing.

## Enforcement

`scripts/guard.sh` blocks destructive commands, secret reads (`printenv`, `env`, `.env`), non-local migrations (an unset `DATABASE_URL` counts as non-local), edits to existing tests, migration edits, and source edits before `plan-approved` or an owner `Approved-by`. Paths are normalized (`..`, `.`, absolute paths, and symlinks) and anything outside the repo is rejected. After approval, only the design scope is writable. A directory and a glob in `design.md` count (`apps/api/**`, `lib/*.ts`). New test files are allowed before approval. `/sdk:ask` runs `bash scripts/sdk phase ask`, which writes `.sdk/phase`. Until `/sdk:new` or `/sdk:code` clears it, Bash is limited to read-only commands. The active change is `SPEC_CHANGE` or the branch name. A block also runs `scripts/notify.sh`. Locally, the guard and `sdk apply` read the `plan-approved` label from `gh pr view` when `Approved-by` is empty.

The agent shell ignores `SDK_ALLOW_TESTS`. Pre-commit unsets it. CI allows deleting a test only when a human added the exact label `tests-approved`.

Claude Code: `.claude/settings.json` is merged, not replaced. PreToolUse matches Bash, Edit, Write, and Read. `permissions.deny` blocks `Read` of `.env*` and `secrets/**`. Stop runs `scripts/notify.sh`. Exit 2 blocks. Slack is sent only when `SLACK_WEBHOOK_URL` is set. Slash commands live in `.claude/commands/sdk/`.

Kiro: `.kiro/hooks/guard.json` uses schema `version: v1`, triggers `PreToolUse` and `Stop`. Init appends hooks by `name`. Exit 2 blocks.

Codex: `.codex/hooks.json` (trusted project hooks). PreToolUse runs `scripts/guard.sh codex`. Exit 2 blocks. Trust the hook with `/hooks` once.

Cursor: `.cursor/hooks.json` runs the guard on `beforeShellExecution`, `beforeReadFile`, and `preToolUse` with `failClosed: true`. Exit 2 denies. Cursor's turn-end hook is `stop`, and it runs `scripts/notify.sh`. Commands live in `.cursor/commands/sdk/`.

Instructions live in `AGENTS.md`. `CLAUDE.md` only imports `@AGENTS.md`. Kiro gets a pointer. Codex and Cursor read `AGENTS.md`. A root `REVIEW.md` is created when missing and is never overwritten. Skills live in `skills/` and are linked into each tool. An existing skills directory is kept; each kit skill is linked beside yours, and a same-name skill stays yours. `--force` refreshes only the kit block in `AGENTS.md`, `CLAUDE.md`, and the Kiro pointer. `scripts/guard.sh` is shared; each tool only adds its hook file. After `/sdk:code` writes tests, source edits wait for `tests-approved`.

Four layers: agent hooks, Lefthook, CI, and the GitHub ruleset. Hooks block env reads, `rm -rf`, force push (`--force`, `-f`, `--force-with-lease`), and hook bypasses (`--no-verify`, `LEFTHOOK=0`, `HUSKY=0`, `core.hooksPath`). The agent cannot edit `scripts/`, hook settings, `specs-driven/config.yaml`, CODEOWNERS, or workflows, and cannot change `Approved-by`.

In a git repo, `init` runs `lefthook install` when `lefthook` or `npx --no-install lefthook` is already available. Otherwise it sets `core.hooksPath=.githooks`. Pre-commit runs format, lint, and typecheck (check mode, staged files in `$STAGED_FILES`) plus `gitleaks git --staged`. Pre-push runs tests. Empty commands print `notice: skip` and do not fail. A missing gitleaks binary fails the commit, unless `SDK_SKIP_GITLEAKS=1`. CI uses pinned `gitleaks/gitleaks-action`, Semgrep `p/default`, and `dependency-review-action` on pull requests (OSV-Scanner is the alternative). `.gitleaks.toml` enables the default rules.

`scripts/ci-gates.sh` diffs against the PR base, or on push against `github.event.before` / the merge-base. It rejects new `eslint-disable`, `@ts-ignore`, `@SuppressWarnings`, `phpcs:ignore`, `rubocop:disable`, and `# noqa`, growth of a phpstan or larastan baseline, edits to tests that already exist on the base, and test deletions without `tests-approved`. Once `tests-approved` exists, tests are frozen at the PR head from when that label was added. If that lookup fails, CI uses the approval commit. If the label is set and no commit resolves, CI fails. Labels match exactly. eslint/tsconfig/ruff/lefthook changes need `lint-config-approved` from an owner. `BOUNDARY_CMD` runs when set. Format, lint, and typecheck in pre-commit should stay under 30s [estimate].

`specs-driven/ruleset.json` requires the `ci` check, one approving review, and code owner review. `require_last_push_approval` is false so a solo owner is not locked out. To let admins bypass, add a `bypass_actors` entry with `actor_type` `RepositoryRole` after you look up the role id. Apply it with:

`gh api --method POST -H "Accept: application/vnd.github+json" repos/<OWNER>/<REPO>/rulesets --input specs-driven/ruleset.json`

Init does not enable it on GitHub.

The `reviewer` skill only posts blocking comments with a reason. It does not edit code, approve, or merge.

Hotfix: branch `hotfix/`, label `hotfix`, still through the guard. CI keeps gitleaks, format, lint, test, and diff gates, and skips mutation, boundary, Semgrep, dependency review, build, and typecheck. One reviewer. Do not disable hooks. Use the `fix` skill.

## Tests and parallel work

`test-writer` writes one new failing test and cites `AC-`. It does not set `SDK_ALLOW_TESTS` and does not edit tests that already exist. `implementer` codes only after that failure and does not edit tests or migrations.

Mutation testing is optional and not part of pre-commit. An empty `MUTATION_CMD` skips CI and `doctor` / `sdk check` warn. Suggestions: Stryker (`npx stryker run`), mutmut (`mutmut run`), PIT (`mvn org.pitest:pitest-maven:mutationCoverage`), go-mutesting (`go-mutesting ./...`). CI fails when the score is below `MUTATION_MIN` (default 70). The command prints `MUTATION_SCORE=<percent>` or a trailing percent.

Open the PR as a draft from the first commit. Review in batches, not line by line. WIP: no more than 3 sessions for one developer [estimate].

## Context

`/clear` when the task changes. `/compact` when the window is full. Rewind a bad edit instead of patching forward. Each month, read `sdk check --prune` and delete rules, skills, and MCP entries the team did not use.

## Agent

Labeling an issue `agent-ready` starts `.github/workflows/agent-ready.yml`. A pull request label does the same. The sender must have write or admin (`GET /repos/{owner}/{repo}/collaborators/{username}/permission`); bots are refused. At most 5 open PRs may carry that label [estimate]. Claude uses `--max-turns 20` and `--max-budget-usd 5`, and the job retries twice (`MAX_RETRIES=2`). `contents: write` stays so checkout can persist credentials and the agent can push its own branch. Logs stay on the job. The agent does not merge.

`.github/workflows/agent-review.yml` reviews every non-draft PR on open, update, and ready, up to `review.maxAutoRuns` (default 3). Each automatic run posts `<!-- sdk-review-run -->`. After the cap, re-run with the `<tool>-review` label, `@<tool> review` from a writer, or Actions → agent-review → Run workflow (`pr_number`). Those do not count. Setup creates the label when `gh` is logged in.

Claude uses `anthropics/claude-code-action` pinned to a commit SHA and `CLAUDE_CODE_OAUTH_TOKEN`. OIDC uses `anthropic_federation_rule_id`, `anthropic_organization_id`, and `anthropic_service_account_id` instead of that token. Codex uses `openai/codex-action` pinned to a SHA and `OPENAI_API_KEY`, or `github-oidc: true` with `identity-provider-id` and `service-account-id`. Cursor runs `agent -p` with `CURSOR_API_KEY` (`cursor-agent` on older installs) and has no OIDC. Kiro runs `kiro-cli chat --v3 --no-interactive` with `KIRO_API_KEY` and has no OIDC.

`/sdk:done` rewrites `specs-driven/feature-map.md` from `specs-driven/specs`. CI fails when a `REQ-` id is missing from that map. Risk on the proposal is `low`, `med`, or `high`. High risk gets the deep review.
