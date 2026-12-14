# Playbook

Owner: `<OWNER>`. The README covers install, commands, the task flow, and labels. This file is the technical detail.

## Levels

`levels: [1, 2, 3, 4, 5]` in `specs-driven/config.yaml` (missing means all eight). A level that is off has no files and no gates. `bash scripts/sdk level` lists them; `bash scripts/sdk level add 6,8`, `remove 4`, `set 1,2,3` change them. Levels are cumulative: a level turns on every level below it.

## Plan

- `/sdk:new` runs `bash scripts/sdk change <id> --capability <name>`, then `sdk draft <id>` pushes and opens a draft PR.
- Proposal + design ≤ 70 non-empty lines: Goal, Out of scope, Must not change, Files, Interfaces, Verify, Risks.
- `Tier: tier-0` is plan only; `quick` or `full` adds tasks.
- Deltas: `ADDED` / `MODIFIED` / `REMOVED`, `REQ-`, EARS (`when`, `if`, `while`, `where` … `shall`), `AC-<change-id>-001`. No vague words (fast, nice). Split a requirement with more than 7 ACs.
- `Risk: low|med|high`. Med needs a code owner; high needs an owner approval and a deep review. Med/high requirements need `Flag: <name>` or `Flag: none`.
- Fallback approval when `gh` is unavailable: the owner writes `Approved-by: <login>` in `proposal.md`. Agents cannot write that line.
- `/sdk:done` merges the delta into `specs-driven/specs/` and rewrites `specs-driven/feature-map.md`. CI fails when a `REQ-` id is missing from the map.

## Guard (`scripts/guard.sh`, called by every tool's hook)

| Blocks | Detail |
| --- | --- |
| Source edits before `plan-approved` | Label actor must be an owner (read with `gh pr view` + PR events, cached ~30 s). A `Kind: fix` tier-0 change from `sdk fix` with no delta skips this unless it edits CI, lint or kit files |
| Edits outside the plan | Only paths, dirs, and globs in `design.md` (`apps/api/**`, `lib/*.ts`) |
| Source edits after tests are written, until `tests-approved` | `/sdk:code` sets `.sdk/phase=tests`; new tests and the plan stay editable |
| Existing tests, applied migrations | Always |
| Secrets | `.env*`, `secrets/**`, `printenv`, `env`, echoing `*TOKEN*` |
| Destructive or bypass commands | `rm -rf /`, force push, `--no-verify`, `LEFTHOOK=0`, `core.hooksPath`, pipe to shell |
| Protected config | `scripts/`, hook files, `specs-driven/config.yaml`, CODEOWNERS, workflows |
| Writes during `/sdk:ask` | Bash limited to read-only commands until the phase clears |

Paths are normalized (`..`, absolute, symlinks); anything outside the repo is rejected. `bash scripts/sdk ...` is always allowed. A block runs `scripts/notify.sh` (Slack when `SLACK_WEBHOOK_URL` is set).

| Tool | Hook file |
| --- | --- |
| Claude | `.claude/settings.json` (merged; also denies `Read` of `.env*`) |
| Cursor | `.cursor/hooks.json` (`failClosed: true`, `stop` runs notify) |
| Codex | `.codex/hooks.json` (trust once with `/hooks`); prompts in `.codex/prompts`, linked to `~/.codex/prompts` |
| Kiro | `.kiro/hooks/guard.json` (schema v1, merged by name) |

Skills live in `{{SKILLS_DIR}}/`. Other tools link each skill there. A same-name skill you wrote is kept and used. `/sdk:init` writes commands and module paths only through `bash scripts/sdk fill KEY=VALUE`, which fills blanks and rejects owner keys. Before that it settles the file overlaps setup left in `specs-driven/pending-decisions.json` (setup keeps your files and never asks): it explains each one, asks the owner, and records the answer with `bash scripts/sdk decide <id>=<choice>`. `sdk check` shows `MISS decisions` while any are open.

## Gates

| Where | Runs |
| --- | --- |
| Pre-commit (Lefthook or `.githooks`) | Format check, lint, typecheck on staged files, `gitleaks git --staged` |
| Pre-push | Tests |
| CI (`ci.yml` → `scripts/ci-gates.sh`) | The same, plus the gitleaks secret scan (`.github/actions/gitleaks`: cached CLI, PR range only), Semgrep `p/default`, OSV-Scanner, optional GitHub Dependency Review, AC↔test trace, feature-map drift, mutation, boundary |
| Diff gates | New `eslint-disable`, `@ts-ignore`, `# noqa`, … ; baseline growth; edits to tests on the base; test deletions without `tests-approved`; lint config changes without `lint-config-approved` |
| Test freeze | Tests are frozen at the commit where a human added `tests-approved`. No commit found → CI fails |
| Ruleset (`specs-driven/ruleset.json`) | `ci` check, one approval, code owner review. Apply: `bash scripts/sdk ruleset` |

Commands come from `scripts/commands.env`. Empty commands skip with a notice. `hotfix` label or `hotfix/*` branch skips mutation, boundary, Semgrep, OSV-Scanner, dependency review, build, and typecheck.

## Mutation and boundaries

- `MUTATION_CMD` (optional): Stryker, mutmut, PIT, go-mutesting. CI fails below `MUTATION_MIN` (70). The command prints `MUTATION_SCORE=<n>` or a trailing percent.
- `BOUNDARY_CMD` (optional): dependency-cruiser, import-linter, deptrac, ArchUnit, go-arch-lint.

## Review

- `/sdk:check` runs the `reviewer` skill locally; `agent-review.yml` runs the same skill on non-draft PRs.
- Blocks only for: empty `Reference / Ticket` in the PR body, file outside the plan, edited existing test, missing `AC-`, secret, new suppression, med/high risk without code owner review, or a rule in `REVIEW.md`.
- PR template sections: `Reference / Ticket` (required: link, ID, or `none` with a reason), `Backlog link` (spec, backlog item), `Change` (plan), `Screenshots / recordings (if any)`, `Evidence artifacts (if any)` (test reports, logs, CI runs, coverage, Playwright traces). `sdk draft` opens the PR with this template.
- `REVIEW.md` at the repo root holds project rules. Setup writes a sample only when missing.
- Automatic runs stop after `review.maxAutoRuns` (default 3, marked `<!-- sdk-review-run -->`). Label, comment, and manual dispatch re-runs do not count.

| Tool | CI action | Secret |
| --- | --- | --- |
| Claude | `anthropics/claude-code-action` (SHA-pinned) | `CLAUDE_CODE_OAUTH_TOKEN` or OIDC |
| Codex | `openai/codex-action` (SHA-pinned) | `OPENAI_API_KEY` or `github-oidc` |
| Cursor | `agent -p` | `CURSOR_API_KEY` |
| Kiro | `kiro-cli chat --v3 --no-interactive` | `KIRO_API_KEY` |

`agent-ready` on an issue starts `agent-ready.yml`: sender needs write access, at most 5 open labeled PRs, Claude capped at 20 turns and $5, the agent never merges.

## Worktrees and sandbox

- Optional modules: `bash scripts/sdk modules` lists them and shows which are on. setup keeps the ones you added.

- `bash scripts/worktree-new.sh <branch>` creates `.worktrees/<branch>`, copies `.env`, and writes `PORT`, `DB_SCHEMA`, `REDIS_PREFIX`, `BROWSER_PROFILE_DIR` to `.worktree.env`. `worktree-prune.sh <branch>` removes it after merge. At most 3 per developer.
- `parallel-batch` runs up to three approved changes in separate worktrees.
- Devcontainer (optional module, off by default): `bash scripts/sdk add devcontainer` adds it, `bash scripts/sdk remove devcontainer` takes it out. Image `<CI_IMAGE>`, no secrets, SSH agent off (`sshAgent: opt-in` in config to enable), firewall off until `SDK_FIREWALL=1`. `.devcontainer/` is committed. setup fills the image, install command, and the firewall hosts from your stack and tool.
- Run it: in VS Code or Cursor, `Dev Containers: Reopen in Container`. From a terminal: `npx @devcontainers/cli up --workspace-folder .`, then `npx @devcontainers/cli exec --workspace-folder . bash`.
- Turn the firewall on: set `"SDK_FIREWALL": "1"` in `containerEnv` of `.devcontainer/devcontainer.json` and rebuild. It needs `NET_ADMIN` (already in `runArgs`). Only the hosts in `.devcontainer/firewall-allow.txt` stay reachable; add a host there when a command is blocked.
- Machine-local state is git-ignored: `.worktrees/`, `.worktree.env`, `.env*`, `.local/`, `.sdk/` (guard phase and label cache), `.npm-cache/`, `.pnpm-store/`, and `.claude/settings.local.json` for Claude Code.
- MCP (optional module, off by default): `bash scripts/sdk add mcp` adds a read-only database server: Claude `.mcp.json`, Cursor `.cursor/mcp.json`, Kiro `.kiro/settings/mcp.json`, Codex `codex mcp`. `bash scripts/sdk remove mcp` takes it out again (edited files are kept). DB access is read-only. `sdk check --prune` lists unused skills and MCP entries.

## Habits

- Open the PR as a draft from the first commit. Review in batches.
- `/clear` when the task changes; rewind a bad edit instead of patching forward.
- If the direction changes, update the plan first.
