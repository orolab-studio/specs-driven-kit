# specs-driven-kit

Adds a specs-driven AI workflow to any repo: plan → owner approves → failing tests → owner approves → code → review. Works with Claude Code, Cursor, Codex, and Kiro. Node 18+.

**Guide: [GUIDE.md](GUIDE.md)** explains, with a diagram, what setup installs in your repo, what each file does, the commands, the optional modules, and typical workflows.

## Install

```bash
npx @orolab/specs-driven-kit@latest
```

`@latest` matters: `pnpx` (`pnpm dlx`) caches packages for about a day, so a bare package name can run an old version. `@latest` forces a fresh one.

Pick tools and platforms (↑/↓, Space, Enter). Then type `/sdk:init` in the agent chat. Re-run to update; your files are kept. Without npm: `npx github:orolab-studio/specs-driven-kit`.

Only the tool and platform you pick are installed. Re-run setup with a different choice and the kit removes the files of what you dropped, but only files it wrote that you have not edited (`specs-driven/manifest.json` records their hashes). Edited files stay and are listed as `kept`. The summary line shows `N removed`. Flags: `--exact` makes `--tool` the full list (drops other tools), `--no-prune` skips removal, `--dry-run` lists what would go.

Pick the levels you want (multi-select after the modules; new installs get L1–L5, a re-run preselects your saved choice). A level that is off has no files and no gates. L1 is always on; a level that needs another adds it and says so.

| Level | Adds | Needs |
| --- | --- | --- |
| L1 Spec | `specs-driven/`, AGENTS.md block, rules, skills, `/sdk` commands, chat-first bug fix, PR template, CODEOWNERS. `sdk check` validates the plan. Always on | |
| L2 Sandbox | Git hooks: pre-commit secret scan (gitleaks) and format/lint, pre-push tests. `sdk check --prune` | |
| L3 Guard | Agent hooks run `guard.sh`: no source edits before `plan-approved`, ask mode read-only, secret reads, destructive commands. `ci.yml` gates, gitleaks action, ruleset | |
| L4 Worktrees | `worktree-new.sh`, `worktree-prune.sh`, `parallel-batch` skill | |
| L5 Tests (TDD) | Test-first step, `tests-approved` freeze, AC ids required in test names | L3 |
| L6 Mutation and boundaries | `MUTATION_CMD`, `BOUNDARY_CMD`, `lint-config-approved` | L3 |
| L7 Notify | `notify.sh` posts guard blocks and agent stops to Slack | L3 |
| L8 Agent CI | `agent-review.yml`, `agent-ready.yml`, review cap, feature-map drift in CI | L3 |

`--levels 1,2,3,5` picks them in CI. `bash scripts/sdk level` shows what is on; `bash scripts/sdk level add 6,8`, `remove 4`, `set 1,2,3` change it. Removing a level deletes its unedited files and keeps edited ones (removing L3 also removes the levels that need it). Saved as `levels: [1, 2, 3, 4, 5]` in `specs-driven/config.yaml`; an install without it (before levels) keeps all eight.

Optional modules are off by default: `mcp` (read-only database MCP server) and `devcontainer` (sandbox with an opt-in firewall). Pick them in the setup prompt, or later: `bash scripts/sdk add devcontainer`, `bash scripts/sdk remove mcp`, `bash scripts/sdk modules` to list. Flags: `--mcp db|none`, `--devcontainer` / `--no-devcontainer`, `--with mcp,devcontainer`, `--without …`. Re-running setup keeps the modules you added (`components:` in `specs-driven/config.yaml`).

With the devcontainer module, `.devcontainer/` is committed. setup fills the image and install command from your stack and writes `firewall-allow.txt` for your registry and agent. Machine-local state (`.worktrees/`, `.env*`, `.local/`, `.sdk/`, `.npm-cache/`, `.pnpm-store/`, `.claude/settings.local.json`) is added to `.gitignore` without touching your own lines. How to run the container and turn on the firewall: `specs-driven/PLAYBOOK.md`.

## Audit before it writes

`bash scripts/sdk audit` (or `npx @orolab/specs-driven-kit@latest audit`, add `--json` for machines) is read-only. It lists every kit file as present, missing, outdated (written by an older kit and not edited: setup updates it in place), partial (edited or merged), or conflicting (your own file at a kit path), and finds files in your repo that do the same job as a kit file: `CLAUDE.md` / `AGENTS.md` / `.cursorrules`, the PR template, an existing CI workflow, husky / lefthook / pre-commit versus `.githooks`, `CONTRIBUTING.md`, `.devcontainer`, `CODEOWNERS`, lint config. Each gets a proposal (`keep-theirs`, `replace` or `keep-both`) with a one-line reason. Nothing changes until the owner confirms: `bash scripts/sdk decide ci=keep-theirs hooks=keep-theirs`. The choice is stored in `specs-driven/manifest.json`; later setup runs skip the kit file and `sdk check` checks your file instead. `replace` keeps a `.sdk-backup` copy. Setup itself never asks about these: it keeps your files, adds nothing next to them, lists the open overlaps in `specs-driven/pending-decisions.json` and prints one line (`3 file overlaps to settle (instructions, pr-template, ci): run /sdk:init in your agent`). `/sdk:init` explains each overlap with its recommendation, asks you in chat, records the answer with `sdk decide` and merges the kit content into your file where you keep yours. `sdk check` and `sdk status` show open overlaps. To decide at setup time (CI), pass `--decide ci=keep-theirs,hooks=keep-both`.

| Option | Use |
| --- | --- |
| `--tool claude,cursor,codex,kiro` | Skip the tool question (CI, scripts). The first is primary and holds the skills |
| `--platform frontend,backend,fullstack,mobile` | Skip the platform question. Only matching rules and skills are installed |
| `--levels 1,2,3,...` | Skip the level question. Default L1–L5 for a new install, else the saved levels |
| `--force` | Rewrite kit files with this version. Edited skills, `REVIEW.md`, and your text outside the kit block are kept |
| `--verbose` | List every file |

## Commands

| Command | What for |
| --- | --- |
| `/sdk` | Status and the next step |
| `/sdk:init` | Once after install: fill build/test/lint commands, module paths, rules, `REVIEW.md`, baseline specs |
| `/sdk:ask` | Read-only questions about the code |
| `/sdk:new <id> <goal>` | Write the plan, open a draft PR, stop |
| `/sdk:code` | Write failing tests and stop; after `tests-approved`, implement (without L5: tests and code together, no stop) |
| `/sdk:check` | Gates (lint, test, secrets, AC↔test trace) and local review; update the PR |
| Just describe the bug in chat | Any language; a pasted stack trace is fine. The `fix` skill starts on its own, tells you which existing requirement the bug breaks (or asks one short question if unsure), writes a failing repro test and a minimal fix. Small fixes edit code right away, no `plan-approved`: review happens on the PR. `/sdk:fix` is an optional shortcut |
| `/sdk:done` | After merge: archive the change, update specs and the feature map |
| `bash scripts/sdk check` | The same checks from a terminal |

Codex: `/prompts:sdk-new` and so on. Kiro: `.kiro/prompts/`.

## One task end to end

One branch and one PR per task. This is the full flow; without L5 steps 3–4 are skipped.

1. Chat: `/sdk:new forgot-password: email a reset link valid 15 minutes`. The agent writes the plan and opens a draft PR.
2. GitHub: the owner reads the plan and adds `plan-approved`.
3. Chat: `/sdk:code`. The agent pushes failing tests and stops.
4. GitHub: the owner reads the tests and adds `tests-approved`.
5. Chat: `/sdk:code` again. The agent implements until the tests pass. CI rejects test edits.
6. Chat: `/sdk:check`. Gates and local review run; the PR is updated.
7. GitHub: mark the PR *Ready for review*. CI and the agent review run (3 automatic runs at most; re-run with the `<tool>-review` label or an `@<tool> review` comment).
8. GitHub: approve and merge.
9. Chat: `/sdk:done`.

## Labels

Setup creates them when `gh` is logged in. An owner is the `owner` in `specs-driven/config.yaml` or a `CODEOWNERS` entry; labels added by bots or non-owners do not count.

| Label | Who adds | Effect |
| --- | --- | --- |
| `plan-approved` | Owner | Unlocks code edits inside the plan. A small bug fix from the `fix` skill does not need it unless it touches CI, lint or kit files |
| `tests-approved` | Owner | Freezes the tests and unlocks implementation |
| `<tool>-review` | Writer | One extra agent review (`claude-review`, `cursor-review`, …) |
| `hotfix` | Owner | Fast lane: skips mutation, boundary, Semgrep, build, typecheck |
| `lint-config-approved` | Owner | Allows eslint, tsconfig, ruff, or lefthook changes |
| `agent-ready` | Writer | On an issue: the CI agent implements it |

## Docs

| Doc | What it covers |
| --- | --- |
| [GUIDE.md](GUIDE.md) | **Guide**: how the kit works (diagram), every installed file and its purpose, commands, modules, workflows, FAQ |
| [docs/diagrams/overview.drawio](docs/diagrams/overview.drawio) | Editable source of the guide diagram (diagrams.net) |
| [PLAYBOOK](templates/PLAYBOOK.md) | Technical detail, installed as `specs-driven/PLAYBOOK.md` |
| [GOVERNANCE](GOVERNANCE.md) | Ownership |
| [RELEASING.md](RELEASING.md) | Release pipeline |

Details: [PLAYBOOK](templates/PLAYBOOK.md). Ownership: [GOVERNANCE](GOVERNANCE.md). The plan/archive loop is inspired by OpenSpec ([NOTICE](NOTICE.md)).

## Maintainers

- Work on `develop`; merging `develop` into `main` releases to npm (`fix:` patch, `feat:` minor, `!`/`BREAKING CHANGE` major; `docs:`/`chore:` alone release nothing).
- Repo secret `NPM_TOKEN`: an npm granular token with read and write on the `@orolab` scope.
- Protect `main` and `develop` (PR + `test` check); let GitHub Actions push to both so the release commit and back-merge go through.
- Full release steps, manual fallback, rollback, and token rotation: [RELEASING.md](RELEASING.md).
