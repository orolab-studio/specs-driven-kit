# specs-driven-kit

Stack-agnostic kit for web, API, database, and mobile. One `setup` installs levels L1–L8. Drive the work from the agent chat.

Node 18+, no dependencies. Installing from npm does not need git access to GitHub.

```bash
npx --yes @orolab/specs-driven-kit setup --yes
```

From GitHub instead: `npx --yes github:orolab-studio/specs-driven-kit setup --yes`.

After that, `bash scripts/sdk` is the same CLI. It is pinned to the kit commit recorded at setup when setup ran from a git checkout, or to the npm version when setup ran from the npm package. Optional: `alias sdk='bash scripts/sdk'`.

## Slash commands

| Command | What it does |
| --- | --- |
| `/sdk` | Status, then the next step |
| `/sdk:ask` | Read-only. Compare options. No edits |
| `/sdk:new` | Plan (spec-change). Stops for `plan-approved` |
| `/sdk:code` | Failing test, then implement |
| `/sdk:check` | Gates, trace, reviewer, draft PR |
| `/sdk:done` | Archive and refresh the feature map |

## CLI

| Command | What it does |
| --- | --- |
| `sdk setup` | Install, detect tools and stack, run doctor. On a TTY it asks before applying the ruleset |
| `sdk check` | Repo, plan, and gate checks. `sdk check --prune` lists unused skills and MCP entries |

`sdk` with no args prints those two lines and points at `/sdk`.

## Approval

An owner adds the GitHub label `plan-approved`. CI checks that the label actor is an owner in `specs-driven/config.yaml` or `CODEOWNERS`. A code-owner PR approval counts the same way. Agents cannot write `Approved-by`.

`tests-approved` and `lint-config-approved` work the same way: a human owner adds the label. Tests added in the PR are frozen at that approval commit.

## Levels

| Level | What implements it | How to verify |
| --- | --- | --- |
| L1 Spec | `/sdk:new`, EARS deltas, `sdk check` | `sdk check` |
| L2 Sandbox | Devcontainer, firewall opt-in, SSH opt-in, monthly prune | `sdk check` reports firewall and ssh-agent. `sdk check --prune` |
| L3 Guard | `scripts/guard.sh` blocks source until `plan-approved`, and after the test-writer step until `tests-approved` | Edit a file outside the plan |
| L4 Worktree | `scripts/worktree-new.sh` copies `.env`, sets a browser profile, writes `.worktree.env` | `bash scripts/worktree-new.sh <branch>` |
| L5 Tests | `test-writer`, then an owner adds `tests-approved` | CI diff gates |
| L6 Mutation and trace | `MUTATION_CMD` warning and stack suggestion. Trace skips untouched templates | `bash scripts/ci-gates.sh mutation` |
| L7 Notify and status | `notify.sh` on guard blocks and on stop. `/sdk` prints status. Cursor uses the `stop` hook | `/sdk` |
| L8 Agent CI | Per-tool `agent-ready` / `agent-review`, feature flags, `BOUNDARY_CMD`, feature map, risk, hotfix lane | `sdk check` |

## What setup detects

Tools: `.claude/` or `CLAUDE.md`, `.cursor/`, `.codex/` or `AGENTS.md`, `.kiro/`. Nothing detected defaults to Claude. `--tool claude,codex` overrides detection. The first name is primary.

Stack: `package.json`, Python, Go, JVM, Flutter, Android, iOS. Stack recipes (`add-web-page`, `add-api-endpoint`, `add-db-migration`, `add-mobile-screen`) install only for the detected stack, or for `--areas`. Re-run setup to add a newly relevant skill. It does not delete files you already have.

An existing skills directory is kept. Each kit skill is linked beside yours, and a same-name skill stays yours. `--force` refreshes only the kit block in `AGENTS.md`, `CLAUDE.md`, and the Kiro pointer. `REVIEW.md` is created when missing and is never overwritten. The reviewer blocks on it when it exists.

`scripts/commands.env` is filled from the stack when the scripts exist. Empty `MUTATION_CMD` and `BOUNDARY_CMD` stay empty and `sdk check` warns with a suggestion (Stryker, mutmut, PIT, go-mutesting; dependency-cruiser, import-linter, deptrac, ArchUnit, go-arch-lint).

## Skills

| Skill or command | Purpose | Level |
| --- | --- | --- |
| `/sdk` | Next step and status | L7 |
| `/sdk:ask` | Read-only explore | L2 |
| `spec-change`, `/sdk:new` | Proposal, design, tasks, EARS delta, risk, feature flag | L1 |
| `test-writer` | One new failing test | L5 |
| `implementer`, `/sdk:code` | Code inside the design, tick tasks | L3 |
| `reviewer`, `/sdk:check` | Blocking review, PR evidence, deep review when risk is high | L6 |
| `/sdk:done` | Archive and feature map | L8 |
| `fix` | Bugfix, or hotfix mode (`hotfix/` branch, fast CI) | L6 |
| `parallel-batch` | Up to three approved worktrees | L4 |
| `add-web-page`, `add-api-endpoint`, `add-db-migration`, `add-mobile-screen` | One stack recipe each | L1 |

Old skills `debug-fix`, `hotfix`, and `pr-evidence` are folded into `fix` and `reviewer`. Setup does not delete them. `sdk check` says when they are safe to remove.

## Four layers

| Layer | Tool | Blocks |
| --- | --- | --- |
| 1 Agent hooks | Each tool's hook file calls `scripts/guard.sh` | Env reads, `rm -rf`, force push, skipping hooks, source edits before approval |
| 2 Git hooks | Lefthook | Format, lint, type, secrets. Pre-push runs tests |
| 3 CI | GitHub Actions | The same checks, Semgrep, dependency review, diff gates, mutation, trace |
| 4 Merge policy | GitHub ruleset | Merge before CI is green or without a human approval |

A `hotfix` label or `hotfix/*` branch skips mutation, boundary, Semgrep, dependency review, build, and typecheck. Gitleaks, format, lint, test, and diff gates still run.

`Risk: high` in the proposal needs an owner approval and a deep agent review. `Risk: med` needs a code owner. A med or high requirement needs `Flag: <name>` or `Flag: none`.

## Auth for agent workflows

Generated for the primary tool. Actions are pinned to commit SHAs.

| Tool | Review and implement | Secret | OIDC |
| --- | --- | --- | --- |
| Claude | `anthropics/claude-code-action` | `CLAUDE_CODE_OAUTH_TOKEN` | Set `anthropic_federation_rule_id`, `anthropic_organization_id`, and `anthropic_service_account_id`, and remove the OAuth token. Do not set both |
| Codex | `openai/codex-action` then `codex exec` | `OPENAI_API_KEY` | `github-oidc: true` plus `identity-provider-id` and `service-account-id`. Do not also set the API key |
| Cursor | `agent -p` (`cursor-agent` on older installs) | `CURSOR_API_KEY` | No headless OIDC |
| Kiro | `kiro-cli chat --v3 --no-interactive` | `KIRO_API_KEY` | No OIDC |

`agent-ready` permissions: `contents: write` so the agent can push its own branch, `pull-requests: write`, `issues: write`. Claude and Codex also get `id-token: write` for the OIDC exchange. Review jobs are read-only except `pull-requests: write`.

Automatic review runs on each non-draft open, update, and ready event, at most `review.maxAutoRuns` times (default 3). Re-run with the `<tool>-review` label (`claude-review` for Claude), `@claude review` from a writer, or Actions → agent-review → Run workflow (`pr_number`). Setup creates that label when `gh` is logged in.

Codex prompts live in `.codex/prompts`. If the project does not load them, copy them to `~/.codex/prompts`. Kiro reads `.kiro/prompts` and `.kiro/steering/sdk.md`.

## Sandbox

The devcontainer does not mount an SSH agent. To opt in, set `sshAgent: opt-in` in `specs-driven/config.yaml` and mount `SSH_AUTH_SOCK`. The firewall stays off until `SDK_FIREWALL=1`. `sdk check` and `doctor` report both.

Worktrees copy `.env` when it exists, keep a separate `BROWSER_PROFILE_DIR`, and write `PORT`, `DB_SCHEMA`, and `REDIS_PREFIX` to `.worktree.env`. `ci-gates.sh` and `pre-commit.sh` source that file. Apps read the same names from the environment (`process.env`, `os.environ`, `System.getenv`, `os.Getenv`).

## Requirements

Claude Code, Codex, Kiro, or Cursor, plus git and `gh auth login`. Also jq, gitleaks, and Lefthook. `doctor` checks them and asks before installing. `--yes` installs on a terminal. CI never installs.

Apply the ruleset after the owner is set, or answer yes when setup asks:

`gh api --method POST -H "Accept: application/vnd.github+json" repos/<OWNER>/<REPO>/rulesets --input specs-driven/ruleset.json`

Details: [templates/PLAYBOOK.md](templates/PLAYBOOK.md). Ownership: [GOVERNANCE.md](GOVERNANCE.md).

## Compared with OpenSpec

The proposal / design / tasks / delta / archive loop is inspired by [OpenSpec](https://github.com/Fission-AI/OpenSpec) (MIT). This kit does not copy their source. It adds the L1–L8 playbook and EARS requirements (`REQ-`, `shall`, `AC-`). See [NOTICE.md](NOTICE.md).
