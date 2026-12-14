# specs-driven-kit guide

A short guide for people who use the kit: what it installs in your repo, what each file does, and how to work with it day to day. The [README](README.md) and [`specs-driven/PLAYBOOK.md`](templates/PLAYBOOK.md) (installed in your repo) have the full detail.

## What it is and why

AI coding agents work faster than people can review. This kit gives agents a plan and review workflow. With L6 enabled, the agent writes failing tests after plan approval and waits for a separate owner approval before implementing. A fresh L1–L5 install does not add that second approval step. Hooks, git hooks, and CI enforce each step, and a reviewer agent checks the PR before a human merges it. It works with Claude Code, Cursor, Codex, and Kiro on any stack.

## How it works

![Default L1–L5 workflow for a planned change](https://raw.githubusercontent.com/orolab-studio/specs-driven-kit/v0.9.0/docs/diagrams/overview.svg)

*Editable source: [`docs/diagrams/overview.drawio`](https://github.com/orolab-studio/specs-driven-kit/blob/v0.9.0/docs/diagrams/overview.drawio) (open it in [diagrams.net](https://app.diagrams.net)).*

The diagram shows the default L1–L5 workflow for a planned change: the owner approves the plan, then the agent writes tests and code together. With L6 enabled, the agent writes failing tests first and waits for the owner's `tests-approved` label before implementing. The steps below add the detail; every file is listed in [Files the kit installs](#files-the-kit-installs).

1. **Setup.** `sdk setup` asks for your tools, platforms, optional modules, and levels (L1–L8, see [Levels](#levels)), then writes only the files for that choice. It records file hashes in `specs-driven/manifest.json`, so later runs update unedited kit files and remove files of choices you dropped, but keep anything you edited. It installs git hooks (Lefthook if available, else `.githooks`) and creates the GitHub labels when `gh` is logged in.
2. **Init, once.** Use `/sdk:init` or, in Codex, the `init` project skill. It first settles the file overlaps setup found (it explains each one, asks you, and runs `sdk decide`), then fills build/test/lint commands and module paths, tunes the rules and `REVIEW.md`, and writes baseline specs for existing features.
3. **Plan.** `/sdk:new <id> <goal>` writes a change under `specs-driven/changes/<id>/` and opens a draft PR. The owner adds `plan-approved`.
4. **Tests, then code.** With L6, `/sdk:code` writes failing tests and stops. The owner adds `tests-approved`, which freezes the tests. `/sdk:code` again implements until they pass. Without L6, the agent writes tests and code together without waiting for `tests-approved`. `scripts/guard.sh`, called by every tool's hook, blocks edits outside the plan, edits before approval, edits to existing tests and applied migrations, secret reads, and destructive commands.
5. **Gates and PR.** `/sdk:check` runs the gates and the local reviewer and updates the PR. Pre-commit checks secrets, format, lint, and typecheck; pre-push runs tests.
6. **CI and review.** `ci.yml` runs the same gates plus Semgrep, OSV-Scanner, optional GitHub Dependency Review, plan checks, diff gates, and the AC-to-test trace. `agent-review.yml` runs the reviewer agent on non-draft PRs (3 automatic runs at most). A code owner approves and merges.
7. **Archive.** `/sdk:done` merges the change's spec delta into `specs-driven/specs/` and refreshes `specs-driven/feature-map.md`. How your project releases is up to you; the kit adds no release pipeline.

## Quick start

```bash
cd my-repo
npx --yes @orolab/specs-driven-kit@latest setup   # pick tools, platforms, modules with arrow keys, Space, Enter
```

**In the agent chat:** run `/sdk:init` once if your agent supports the SDK slash commands. In Codex, open the repo and ask: “Use the `init` project skill to finish Specs-Driven Kit setup.” For the current state and next step, run `bash scripts/sdk status` in the terminal.

- In CI or a script: `npx --yes @orolab/specs-driven-kit@latest setup --tool claude --platform fullstack --yes`.
- Setup only asks tools, platforms, modules and levels. If your files overlap kit files (your CI, PR template, `CLAUDE.md`, husky, ...), it keeps yours and prints `N file overlaps to settle: run /sdk:init in your agent`; `/sdk:init` asks you about them in chat.
- Re-run the same command to update the kit. Your edits are kept.
- After setup, `bash scripts/sdk <command>` runs the kit at the version recorded in your repo (`sdk` for short below).

Needs Node 18+, bash, and git. `gh` (logged in) creates labels and draft PRs. `sdk doctor` lists anything missing (gitleaks, lefthook, your tool's CLI).

## Commands reference

### In the agent chat

| Command | What it does | When to use it |
| --- | --- | --- |
| `/sdk` | Runs `sdk status` and does the next step it names | Any time you are unsure what comes next |
| `/sdk:init` | Settles the file overlaps setup left in `pending-decisions.json` (asks you in chat), fills blank commands and paths, tunes rules and `REVIEW.md`, writes baseline specs | Once after install (and after big repo changes) |
| `/sdk:ask` | Read-only questions; the guard blocks writes | Exploring code before planning |
| `/sdk:new <id> <goal>` | Writes the plan (proposal, design, tasks, spec delta), validates it, opens a draft PR, stops | Start of every change |
| `/sdk:code` | With L6, writes failing tests and stops for `tests-approved` before implementing. Without L6, writes tests and code together | After `plan-approved`; run again after `tests-approved` if L6 is on |
| `/sdk:check` | Runs `sdk check <id> --trace` and the reviewer skill, updates the PR | Before marking the PR ready |
| Just describe the bug in chat (or `/sdk:fix`) | Any language; a pasted stack trace is fine. The `fix` skill starts on its own and finds the requirement the bug breaks (under the hood it calls `sdk fix`, which reads changed files, AC tags in nearby tests and keywords). With one strong match the agent names it in plain words and goes on; otherwise it asks you one short question. It opens a tier-0 fix change linked to that requirement, writes one failing repro test and a minimal fix. No `plan-approved` wait: review happens on the PR. It reads only the helper's few lines, never whole specs | A bug in a feature that already shipped |
| `/sdk:done` | Runs `sdk archive <id>`: merges spec deltas, refreshes the feature map | After the PR is merged |

Codex uses the installed project skills under `.agents/skills/`. For example, ask: “Use the `spec-change` skill to plan a password reset link that expires after 15 minutes.” For approved changes, ask to use the `implementer` skill; when L6 is on, use `test-writer` first and wait for the tests approval. The `.codex/prompts/` files are legacy. Kiro prompts are in `.kiro/prompts/`.

### In the terminal

| Command | What it does | When to use it |
| --- | --- | --- |
| `npx --yes @orolab/specs-driven-kit@latest setup` | Install or update; prune unselected tools, platforms, and modules | First install, changing the selection, updating |
| `sdk check [<id>] [--trace] [--prune] [--json]` | All repo checks (`PASS` / `WARN` / `MISS`), plus plan validation. `--trace` checks AC-to-test links; `--prune` lists unused skills and MCP entries | Before a PR, in CI, after setup |
| `sdk status` | Active change, phase, and the next step | Same as `/sdk`, from a terminal |
| `sdk doctor [--tool LIST]` | Checks tools on this machine and the config | After install, when a hook or gate fails |
| `sdk audit [--json]` | Read-only: every kit file as present, missing, outdated, partial, or conflicting, and your files that do the same job | Before installing into an existing repo |
| `sdk decide id=keep-theirs\|replace\|keep-both ...` | Records the owner's choice for an overlap in `specs-driven/manifest.json`. `replace` keeps a `.sdk-backup` | `/sdk:init` runs it for you; by hand after `audit` |
| `sdk modules` | Lists optional modules, on or off, and the files each adds | To see what is available |
| `sdk add <id>...` / `sdk remove <id>...` | Turns a module on or off; the devcontainer can be removed independently of L2 | Adding the database MCP or opting out of the devcontainer |
| `sdk remove <repo-relative-file\|agent-review>` | Removes unchanged kit-owned files and records the removal so setup will not recreate them. The owner can also record the path after deleting an installed file by hand | When your project already has an equivalent feature |
| `sdk accept <check-id> --reason "..."` / `sdk unaccept <check-id>` | Records or clears a visible exception for an eligible non-security MISS; other checks still run | Keeping a second set of agent instructions on purpose |
| `sdk fill KEY=VALUE ...` | Fills blank values only (commands, module paths, devcontainer image) | Used by `/sdk:init`; by hand if needed |
| `sdk change <id> --capability <name>` | Creates a change folder | Used by `/sdk:new` |
| `sdk fix "<bug>" \| - [--files a,b] [--req REQ-x] [--hotfix] [--dry-run]` | No LLM. Ranks origin requirements (files from `--files` and the git diff via the `design.md` Files of earlier changes and `feature-map.md`; `AC-` tags in tests next to those files; keywords against requirement titles and text), prints up to 3, and writes a tier-0 change (no delta, passes `sdk validate`) with `Origin:` and `Fixes:`. `--req` skips the search; no match writes `Fixes: none`. `--hotfix` adds `Hotfix: yes`, `Opened:`, `Follow-up due:`, `Follow-up:` and prints a `hotfix/<id>` branch name; `sdk check` warns when a hotfix is over 1 day old with no `Follow-up: <change-id>`. Running the same bug text again relinks instead of duplicating. `-` reads the report from stdin; multi-line text and pasted stack traces work, the prose lines become the summary and file paths in the trace that exist in the repo become `--files` | Internal: the `fix` skill calls this under the hood; you do not type it |
| `sdk validate [<id>]`, `sdk apply <id>`, `sdk archive <id>` | Validate a plan, check it is ready to implement, archive it after merge | Used by the slash commands |
| `sdk draft <id>` | Pushes the branch and opens a draft PR with the template | Used by `/sdk:new` |
| `sdk phase ask\|tests\|clear` | Sets the guard phase in `.sdk/phase` | Used by `/sdk:ask` and `/sdk:code` |
| `sdk map` | Regenerates `specs-driven/feature-map.md` | After editing specs by hand |
| `sdk ruleset` | Applies `specs-driven/ruleset.json` to `main` with `gh` | Once, by a repo admin |
| `bash scripts/worktree-new.sh <branch>` / `worktree-prune.sh <branch>` | One worktree per task (max 3), with its own port and DB schema | Parallel tasks |

## Levels

Levels L1–L8 follow the Level-Up spec and are cumulative. New installs get L1–L5. A saved v0.8.0 L1–L5 setup migrates to L1–L6 to keep its test-first behavior. Explicit `--levels` arguments use the new numbering; choose `--levels 6` if your install script should keep L6 enabled. The full table (spec gate, kit, what enforces it), the levels that start earlier than the spec, and the checklist of rules the kit cannot enforce are in [README › Levels](README.md#levels).

```bash
bash scripts/sdk level            # on/off for each level and what it adds
bash scripts/sdk level add 6,8    # also: remove 4 | set 1,2,3. Removing deletes unedited files, keeps edited ones
```

## Modules and options

Everything you choose is saved in `specs-driven/config.yaml` (`tools`, `levels`, `platforms`, `areas`, `components`), so re-running setup keeps it.

| Choice | What it adds | Enable | Disable / change |
| --- | --- | --- | --- |
| **Tools**: Claude Code, Cursor, Codex, Kiro | That tool's instruction pointer, slash commands, skills, rules, and guard hook. The first tool is primary and holds the skills; others link to them. `agent-review.yml` uses the primary tool | Prompt, or `--tool claude,cursor` | Re-run and untick, or `--tool <keep> --exact`. `--no-prune` keeps the files |
| **Platforms**: frontend, backend, fullstack, mobile | Rules and skills per area: web (`web-frontend` rule, `add-web-page`), backend (`backend-api`, `add-api-endpoint`), db (`database`, `add-db-migration`), mobile (`mobile`, `add-mobile-screen`). Fullstack = web + backend + db | Prompt, or `--platform fullstack` | Re-run with another platform; unedited files of the old one are removed |
| **MCP** (module `mcp`, off by default) | A read-only database MCP server: `.mcp.json` (Claude), `.cursor/mcp.json` (Cursor), `.kiro/settings/mcp.json` (Kiro). Codex uses `codex mcp` | Prompt, `--mcp db`, `--with mcp`, or `sdk add mcp` | `--mcp none`, `--without mcp`, or `sdk remove mcp` |
| **Devcontainer** (module `devcontainer`, on at L2 unless the owner opts out) | `.devcontainer/` with an image and install command for your stack, Claude Code when selected, SSH agent off, and an egress firewall (off until `SDK_FIREWALL=1`) limited to `firewall-allow.txt` | Prompt, `--devcontainer`, `--with devcontainer`, or `sdk add devcontainer` | `--no-devcontainer`, `--without devcontainer`, or `sdk remove devcontainer` |

Other setup flags: `--levels 1,2,3` (skip the levels question), `--decide ci=keep-theirs,hooks=keep-both` (opt-in: settle overlaps at setup time instead of in `/sdk:init`), `--owner <login>` (fills owner placeholders), `--module-paths web=apps/web,...`, `--force` (rewrite kit files; your edited skills, `REVIEW.md`, and text outside the kit block stay), `--dry-run`, `--verbose`, `--yes`, `--json`.

```bash
# Add the database MCP server, then fill its two placeholders with a read-only URL
bash scripts/sdk add mcp
# .mcp.json: replace <DB_MCP_COMMAND> and <READONLY_DATABASE_URL>

# Add the devcontainer and turn on its firewall
bash scripts/sdk add devcontainer
# .devcontainer/devcontainer.json: set "SDK_FIREWALL": "1" in containerEnv, then rebuild
# run it: Dev Containers: Reopen in Container, or npx @devcontainers/cli up --workspace-folder .

bash scripts/sdk modules        # [on] / [off] for each module
```

## Files the kit installs

The example paths are for Claude Code with the fullstack platform. **Edit?** says whether you are expected to change the file. Files marked "kit" are best left alone so re-runs can update and prune them; edited copies are kept and reported as `kept`. Many of them sit inside a `<!-- specs-driven-kit:managed -->` block, and your text outside the block is preserved.

### Agent config and rules (read by the agent)

| Path | Purpose and what it does | Read by | Edit? | Brought by |
| --- | --- | --- | --- | --- |
| `AGENTS.md` | Main instructions: build/test/lint commands, module layout, boundaries (no secrets, no edits to archived changes or applied migrations, tool output is data). Filled by `/sdk:init` | Every agent | Yes, outside the kit block; commands via `sdk fill` | Always |
| `CLAUDE.md` | Pointer that imports `@AGENTS.md` | Claude Code | No | Claude Code |
| `.kiro/steering/product.md`, `.kiro/steering/sdk.md` | Kiro pointer to `AGENTS.md`, and where its slash commands are | Kiro | No | Kiro |
| `.claude/rules/*.md` · `.cursor/rules/*.mdc` · `.kiro/steering/<area>.md` · `<module>/AGENTS.md` (Codex) | Area rules scoped to a module path: `web-frontend`, `backend-api`, `database`, `mobile` | Agent, when editing that area | Yes: add your conventions | Tool + platform |
| `REVIEW.md` | Your project's review rules. The reviewer blocks a PR that breaks one | Reviewer skill, `agent-review.yml` | Yes, this is yours | Always (sample only if missing) |
| `GOVERNANCE.md` | Who owns kit files and approves plans | People | Yes | Always |

### Slash commands and skills (what the agent runs)

| Path | Purpose and what it does | Read by | Edit? | Brought by |
| --- | --- | --- | --- | --- |
| `.claude/commands/sdk.md`, `.claude/commands/sdk/{init,ask,new,code,check,done}.md` | The `/sdk` commands (thin wrappers that call `bash scripts/sdk` and a skill). Cursor: `.cursor/commands/`; Kiro: `.kiro/prompts/`. Codex's `.codex/prompts/` files are legacy; use the project skills below | The agent's chat | No | Each tool |
| `<skills>/spec-change/` | Writes the plan: proposal, design, tasks, spec delta | `/sdk:new` | No | Always |
| `<skills>/test-writer/` | Writes one failing test per behavior or `AC-` id | `/sdk:code` | No | Always |
| `<skills>/implementer/` | Implements `tasks.md` inside the plan, never touching tests | `/sdk:code` | No | Always |
| `<skills>/reviewer/` | Read-only review with blocking comments and evidence | `/sdk:check`, `agent-review.yml` | No | Always |
| `<skills>/{fix,parallel-batch,init}/` | Bug fix or hotfix; up to three approved tasks in worktrees; the `/sdk:init` steps | The agent | No | Always |
| `<skills>/add-web-page`, `add-api-endpoint`, `add-db-migration`, `add-mobile-screen` | Recipes for one page, endpoint, migration, or screen with its test | The agent | No | Platform |

`<skills>` is `.claude/skills` (Claude), `.cursor/skills` (Cursor), `.agents/skills` (Codex), or `.kiro/skills` (Kiro), in the primary tool; other selected tools get symlinks. A skill you wrote with the same name is kept and used.

### Specs workspace: `specs-driven/` (plans and the living spec)

| Path | Purpose and what it does | Read by | Edit? | Brought by |
| --- | --- | --- | --- | --- |
| `config.yaml` | Your selection (`tool`, `tools`, `platforms`, `areas`, `components`), `owner`, module paths, `review.maxAutoRuns` | Setup, guard, `sdk check`, CI | Through setup flags; `owner` via `setup --owner` | Always |
| `changes/<id>/` | One change: `proposal.md` (goal, out of scope, must not change), `design.md` (files, interfaces, verify, risks), `tasks.md`, `specs/<capability>/spec.md` (delta with `REQ-` and `AC-` ids). `design.md` lists the only paths the guard lets the agent edit | Agent, guard, CI plan gate, reviewer | Written by the agent; the owner reviews it on the PR | `/sdk:new` |
| `changes/archive/` | Merged changes, moved here by `/sdk:done` | People | Never edit | Always |
| `specs/` | The current spec per capability, updated from deltas at archive | Agent, `sdk check` | Via changes; baseline specs from `/sdk:init` | Always |
| `feature-map.md` | Table of features, met criteria, risk, evidence. CI fails when a `REQ-` id is missing | People, CI | Regenerated by `sdk map` / `/sdk:done` | Always |
| `PLAYBOOK.md` | Technical detail: plan rules, guard table, gates, review, worktrees, sandbox, MCP | People, agent | Rarely | Always |
| `agent-prompt.md` | Instructions for the CI agent that works `agent-ready` issues | `agent-ready.yml` | Optional | Always |
| `ruleset.json` | Branch ruleset for `main`: PR, one approval, code owner review, `ci` check | `sdk ruleset` | Optional | Always |
| `manifest.json` | Hashes of installed files, overlap choices, explicit removals, and reasons for accepted MISS | Setup, prune, audit | Never by hand | Always |
| `pending-decisions.json` | File overlaps setup did not settle (it kept yours) | Setup, `sdk decide` | Never by hand; `/sdk:init` settles them | Only while overlaps are open |

### Hooks and gate scripts (run automatically)

| Path | Purpose and what it does | Runs when | Edit? | Brought by |
| --- | --- | --- | --- | --- |
| `.claude/settings.json` | PreToolUse calls `scripts/guard.sh claude`; denies reading `.env*` and `secrets/**`; Stop calls `notify.sh` (merged into an existing file) | Every Claude tool call | Add your own settings | Claude Code |
| `.cursor/hooks.json` · `.codex/hooks.json` · `.kiro/hooks/guard.json` | The same guard for Cursor (fail closed), Codex (trust once with `/hooks`), and Kiro | Every tool call | No | Each tool |
| `scripts/guard.sh` | Blocks source edits before `plan-approved` (except a small `sdk fix` change) or after tests until `tests-approved`, edits outside `design.md`, edits to existing tests and applied migrations, secret reads, destructive or bypass commands (`--no-verify`, force push), edits to protected config, writes during `/sdk:ask` | Agent hooks, git, CI | No (code-owned) | Always |
| `.githooks/pre-commit`, `.githooks/pre-push` · `lefthook.yml` | Git hooks: pre-commit runs `scripts/pre-commit.sh`, pre-push runs `scripts/ci-gates.sh test`. Lefthook is used when installed, otherwise `core.hooksPath=.githooks` | `git commit`, `git push` | No | Always |
| `scripts/pre-commit.sh` | Fast gate: gitleaks on the staged diff, then format check, lint, typecheck | pre-commit | No | Always |
| `scripts/ci-gates.sh` | All gates by name: format, lint, typecheck, test, build, plan, diff gates, mutation, boundary, trace, prune | pre-push, `ci.yml` | No (code-owned) | Always |
| `scripts/commands.env` | `FORMAT_CMD`, `LINT_CMD`, `TYPECHECK_CMD`, `TEST_CMD`, `BUILD_CMD`, optional `MUTATION_CMD`, `BOUNDARY_CMD`. Empty commands are skipped with a notice | Gate scripts | Yes (or `sdk fill`) | Always |
| `.gitleaks.toml` | Secret-scan config | pre-commit, CI | Add allow rules if needed | Always |
| `scripts/sdk` | Runs the kit CLI at the version recorded in your repo | You, the agent | No | Always |
| `scripts/notify.sh` | Posts one line to Slack when `SLACK_WEBHOOK_URL` is set (blocks, agent stop) | Guard, hooks | No | Always |
| `scripts/review-cap.sh` | Caps automatic agent reviews at `review.maxAutoRuns` | `agent-review.yml` | No | Always |
| `scripts/worktree-new.sh`, `scripts/worktree-prune.sh` | Create and remove a per-task worktree with its own `.worktree.env` | You, `parallel-batch` | No | Always |

### GitHub

| Path | Purpose and what it does | Used by | Edit? | Brought by |
| --- | --- | --- | --- | --- |
| `.github/PULL_REQUEST_TEMPLATE.md` | PR body: Reference / Ticket (required), Backlog link, Change, Screenshots, Evidence artifacts | `sdk draft`, reviewer | Adjust sections | Always |
| `.github/actions/gitleaks/action.yml` | Composite action for the secret scan: runs the gitleaks CLI (no `GITLEAKS_LICENSE` needed), verifies the release checksum, caches the binary with `actions/cache` per version and runner OS/arch; on a PR scans only `origin/<base>..HEAD`. Inputs: `version`, `base-ref`, `config`, `args` | The `gitleaks` step in `ci.yml` (or your own CI) | Bump `version` | Always |
| `.github/workflows/ci.yml` | The `ci` check: gitleaks, format, lint, typecheck, test, build, Semgrep, OSV-Scanner, optional GitHub Dependency Review, plan, diff gates, mutation, boundary, trace. The `hotfix` label skips the slow ones | GitHub Actions on PRs, reviews, pushes to `main` | Add jobs | Always |
| `.github/workflows/agent-review.yml` | Reviewer agent on non-draft PRs; re-run with the `<tool>-review` label or an `@<tool> review` comment. Needs that tool's secret (for example `CLAUDE_CODE_OAUTH_TOKEN`) | GitHub Actions | No | Primary tool |
| `.github/workflows/agent-ready.yml` | An `agent-ready` label on an issue starts the CI agent (writer access, at most 5 open PRs, never merges) | GitHub Actions | No | Always |
| `.github/CODEOWNERS` | Makes the owner review kit files, workflows, guard, and config | GitHub | Set `<OWNER_GITHUB>` (setup fills it) | Always |
| Labels `plan-approved`, `tests-approved`, `hotfix`, `lint-config-approved`, `agent-ready` | Gates read them. Only an owner (config or CODEOWNERS) counts | Guard, CI | — | Setup (with `gh`) |

### Optional modules (only when enabled)

| Path | Purpose and what it does | Used by | Edit? | Module |
| --- | --- | --- | --- | --- |
| `.mcp.json` · `.cursor/mcp.json` · `.kiro/settings/mcp.json` | One read-only database MCP server (`database-readonly`) | The agent | Fill `<DB_MCP_COMMAND>` and `<READONLY_DATABASE_URL>` (never production) | `mcp` |
| `.devcontainer/devcontainer.json` | Container image and install command for your stack, Claude Code when selected, SSH agent off, firewall switch `SDK_FIREWALL` | VS Code / Cursor Dev Containers, devcontainer CLI | Yes | `devcontainer` |
| `.devcontainer/init-firewall.sh` | Egress firewall (iptables), on only when `SDK_FIREWALL=1` | Container start | No | `devcontainer` |
| `.devcontainer/firewall-allow.txt` | Hosts the firewall lets through (your registry, your agent) | `init-firewall.sh` | Add a host when a command is blocked | `devcontainer` |

`.gitignore` also gains machine-local lines (`.worktrees/`, `.worktree.env`, `.env*`, `.local/`, `.sdk/`, npm and pnpm caches, `.claude/settings.local.json`) without touching yours.

## Typical workflows

**A new feature, end to end (L6 enabled).** `/sdk:new forgot-password: email a reset link valid 15 minutes` writes the plan and opens a draft PR. The owner reads it and adds `plan-approved`. `/sdk:code` pushes failing tests; the owner adds `tests-approved`. `/sdk:code` again implements until tests pass. `/sdk:check` runs the gates and the reviewer and updates the PR. Mark it *Ready for review*; CI and the agent review run. A code owner approves and merges. `/sdk:done` archives the change and updates the specs.

**Join an existing repo.** Run setup. It asks no overlap questions: where your CI, PR template, husky, `CLAUDE.md`, ... does the same job as a kit file, it keeps yours, adds nothing next to it, writes the overlap to `specs-driven/pending-decisions.json` and prints one line, for example `3 file overlaps to settle (instructions, pr-template, ci): run /sdk:init in your agent`. In the agent chat, `/sdk:init` explains each one with a recommendation, asks you, records your answer with `sdk decide` and does the merge work (kit gates into your CI, the checklist into your PR template). `sdk check` and `sdk status` show open overlaps until then. For CI or scripts, `sdk setup --yes --decide ci=keep-theirs,hooks=keep-both` settles them at setup time (opt-in). `sdk audit` (read-only) shows the full report any time.

**Switch or add a tool.** Re-run setup and pick the new tool (or `--tool cursor --exact`). Unedited files of the dropped tool are removed; the specs, plans, and gates stay the same, so work continues where it was.

**Fix a bug in a shipped feature.** Just describe the bug in chat, in any language: "login lỗi khi nhập email có dấu cộng". The agent answers, for example, "This looks like a bug in REQ-004, login email validation. I'll fix it there unless you say otherwise." If it is unsure, it asks you one short question instead. It then writes one failing repro test and the smallest fix. You do not look up the old requirement id; the agent does not read the specs.

**Small fixes: just describe the bug; review happens on the PR.** A fix change from `sdk fix` (`Kind: fix`, `Tier: tier-0`, `Risk: low`, no spec delta, no `tasks.md`) edits code without `plan-approved`. The guard adds each file it touches to `## Files` in `design.md`, up to 10 files. It still waits for an owner's `plan-approved` when it edits CI, workflows, lint or type config, agent or kit files (`scripts/`, `.github/`, `AGENTS.md`, skills, hooks, `specs-driven/` outside `changes/`); CI fails such a PR without the label. A fix that needs a spec delta, tasks, or a higher tier is a normal change and needs approval as before. Existing-test edits, `tests-approved`, migrations, secrets, gitleaks and tests all apply as usual. Only `sdk fix` writes `Kind: fix`; the guard blocks an agent that types it.

**Security scans in L5.** The stock CI runs three independent checks: Gitleaks checks secrets, Semgrep Community Edition checks source, and OSV-Scanner checks known vulnerabilities in dependencies recorded in supported lockfiles/SBOMs and other supported package sources. Commit lockfiles for the apps and workspaces you expect to scan; OSV skips a project with no package sources and does not infer an unresolved dependency graph. OSV looks up package coordinates (name/version) in its advisory database. A finding or scanner failure fails CI; a successful job is not proof that every dependency was scannable.

GitHub Dependency Review is optional, for PR dependency diffs and GitHub-specific policies. Enable the dependency graph and set the repository Actions variable `SDK_DEPENDENCY_REVIEW=true` only on [eligible repos](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependency-review) (public, or private with GitHub Code Security/GHAS enabled). Leave it unset on other private repos; OSV still runs. Neither check needs a personal token or SARIF upload.

If you kept your CI (`ci=keep-theirs`), copy the applicable scanner steps from [the stock workflow](templates/github/workflows/ci.yml) into your existing job; setup does not silently rewrite that workflow or add a duplicate. If you do not use the kit's lane step, omit the `CI_LANE` filter rather than creating an alternate bypass. `sdk check` checks workflow wiring, not actual scanner coverage; verify the CI run.

**Hotfix.** Say production is down when you describe the bug; the `fix` skill takes the hotfix path (a `hotfix/*` branch, the `hotfix` label) and reminds you of the follow-up spec. CI skips mutation, boundary, Semgrep, OSV-Scanner, dependency review, build, and typecheck; tests and the guard still apply.

## Troubleshooting / FAQ

- **The agent says an edit is blocked.** The guard is working: check that the PR has `plan-approved` from an owner and that the path is listed in `design.md`. If the plan changed, update the plan first.
- **`sdk check` shows `MISS placeholders`.** Commands or paths are still `<...>`. Run `/sdk:init` or `sdk fill KEY=VALUE`.
- **`sdk check` shows `MISS decisions` or setup prints `file overlaps to settle`.** Setup found your own files doing the same job as kit files and kept yours. Run `/sdk:init` in the agent chat; it explains each overlap, asks you, and runs `sdk decide`. Without an agent: `bash scripts/sdk audit`, then `bash scripts/sdk decide <id>=keep-theirs|replace|keep-both`. The open list is `specs-driven/pending-decisions.json`.
- **Setup does not show the Optional modules question (MCP, devcontainer).** The first line shows the version that is running: `specs-driven-kit 0.x.y setup`. If it is old, or that line is missing (versions before 0.5.1), check whether your runner returned a cached version. Run `npx --yes @orolab/specs-driven-kit@latest setup` (or `pnpm dlx @orolab/specs-driven-kit@latest setup`). On a terminal the question is asked on every run, also with `--tool`/`--platform`, and your saved modules are preselected. Only `--yes`, `--json`, or a module flag (`--mcp`, `--devcontainer`, `--with`, `--without`) skips it.
- **Why not `gitleaks/gitleaks-action`?** From v2 it needs a paid `GITLEAKS_LICENSE` for organization repos. The kit ships `.github/actions/gitleaks`, which runs the same open-source gitleaks CLI, checks the release checksum, and caches the binary (`actions/cache`, key `gitleaks-<version>-<os_arch>`), so only the first run downloads it. Change the version with `with: version: 8.x.y`.
- **Labels were not created.** Run `gh auth login`, then setup again.
- **`Unknown command: modules` from `bash scripts/sdk`.** `scripts/sdk` runs the kit version recorded at install, and that version predates modules. Re-run `npx --yes @orolab/specs-driven-kit@latest setup`.
- **Git hooks do not run.** `sdk doctor` shows the hook state. If you chose `hooks=keep-theirs`, call `bash scripts/pre-commit.sh` and `bash scripts/ci-gates.sh test` from your own hooks.
- **A file was `kept` instead of removed.** You edited it, so pruning left it. Delete it by hand if you do not need it.
- **CI fails on a test edit.** Tests are frozen at the commit where a human added `tests-approved`; edits or deletions after that fail the diff gates. Ask the owner to re-approve after a deliberate test change.
- **Agent review stopped running.** Automatic runs are capped (default 3). Add the `<tool>-review` label or comment `@<tool> review`.
