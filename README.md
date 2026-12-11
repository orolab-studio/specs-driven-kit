# specs-driven-kit

Adds a specs-driven AI workflow to any repo: plan, implement, check, and review. A fresh install uses L1–L5. Turn on L6 for the separate failing-test and owner-approval step before implementation. Works with Claude Code, Cursor, Codex, and Kiro. Node 18+.

**Guide: [GUIDE.md](GUIDE.md)** explains, with a diagram, what setup installs in your repo, what each file does, the commands, the optional modules, and typical workflows.

## Install

```bash
npx @orolab/specs-driven-kit@latest
```

`@latest` matters: `pnpx` (`pnpm dlx`) caches packages for about a day, so a bare package name can run an old version. `@latest` forces a fresh one.

Pick tools and platforms (↑/↓, Space, Enter). Then run `/sdk:init` in an agent with SDK slash commands. In Codex, open the repo and ask: “Use the `init` project skill to finish Specs-Driven Kit setup.” Re-run to update; your edits are kept. Without npm: `npx github:orolab-studio/specs-driven-kit`.

Only the tool and platform you pick are installed. Re-run setup with a different choice and the kit removes the files of what you dropped, but only files it wrote that you have not edited (`specs-driven/manifest.json` records their hashes). Edited files stay and are listed as `kept`. The summary line shows `N removed`. Flags: `--exact` makes `--tool` the full list (drops other tools), `--no-prune` skips removal, `--dry-run` lists what would go.

## Levels

Levels follow the Level-Up spec and are cumulative: turning on a level turns on every level below it. New installs get L1–L5; L1 is always on. `[estimate]` numbers live under `limits:` in `specs-driven/config.yaml`.

| Level | Spec gate | Kit | Enforced by |
| --- | --- | --- | --- |
| L1 Basic Setup | Trimmed instruction file, ≥3 scoped rules, ≥3 skills, an owner, changes through PRs | AGENTS.md block, rules, skills, `/sdk` commands, CODEOWNERS for kit files, `owner:` in config | `sdk check` |
| L2 Advanced Setup | Devcontainer on the CI image, no prod secrets, least-privilege MCP, rule and skill pruning | `.devcontainer/` (firewall opt-in), Context7 MCP (`mcp-db` optional, read-only), agent hooks: `guard.sh` blocks secret reads and destructive commands, Claude sandbox `denyRead` backstop, `sdk check --prune` | agent hooks |
| L3 Plan-First | Multi-file PRs carry a plan (files, interfaces, verify) of ≤1 screen, approved by a person; a changed plan is approved again | `/sdk:new`, plan template, `plan-approved` label (owner only), ask mode read-only, `sdk draft` | guard (no source edits before approval), `ci-gates.sh plan` (multi-file, `limits.planLines`, re-approval after plan edits) |
| L4 Isolation | One task per worktree; setup script for port, schema, `.env`, cache; prune after merge | `worktree-new.sh` (under 2 min warning), `worktree-prune.sh`, `sdk draft` opens `change/<id>` in its own worktree | guard and `worktree-new.sh` cap (`limits.sessions`, per clone) |
| L5 Enforcement | Agent hooks, git hooks (<30s), CI gate, branch ruleset, no new suppressions, read-only reviewer agent | lefthook / `.githooks`, gitleaks, `ci.yml`, ruleset applied at setup, `reviewer` subagent, owner-only `hotfix` lane | guard (hook bypass, force push, non-local migrations), pre-commit, CI, ruleset |
| L6 Spec-Driven + TDD | EARS specs with ids and out-of-scope; tests cite ids and come first; CI blocks test edits in the implementation commit; mutation testing | delta specs with unique REQ ids, AC ids, `tests-approved` (owner only), `MUTATION_CMD` | guard (test freeze, tests gate), `ci-gates.sh trace` and `mutation` |
| L7 Parallel | WIP ≤3 per dev; hook stops on plan deviation; notification hook; draft PR as status board | outside-plan block, migration-file block, `notify.sh`, draft PRs | guard |
| L8 Autonomous Agentic | Headless CI on `agent-ready`; OIDC; turn, retry and budget limits; agents never merge; cap on agent PRs; feature flags; daily feature map | `agent-ready.yml`, `agent-review.yml`, review cap (`limits.maxAgentPrs`), boundary check, feature-map drift | guard (`gh pr merge`), workflows |

**Earlier than the spec.** The spec lists "no destructive commands" under L5. The kit blocks them from L2, together with secret reads, because both come from the same guard. The spec allows a tool to arrive earlier than its level.

`--levels 1,2,3,5` picks levels in CI (closed downward: this installs L1–L5). `bash scripts/sdk level` shows what is on; `level add 6`, `remove 7`, `set 1,2,3` change it. Removing a level removes every level above it and deletes only unedited files. On upgrade from v0.8.0, saved L1–L5 migrates to L1–L6 to keep test-first approval. Explicit `--levels` values use the new numbering: pass `--levels 6` if an install script should keep L6 (and all lower levels) enabled.

### Not enforceable: checklist for people

The kit cannot check these. Review them each sprint:

- [ ] The instruction file is trimmed, and rules and skills are pruned when they stop helping (L1, L2).
- [ ] No production secret is reachable from the devcontainer or CI image (L2).
- [ ] The plan really lists files, interfaces and how to verify (L3).
- [ ] Tests fail for the right reason before code is written (L6).
- [ ] Out-of-scope items in the spec are respected (L6).
- [ ] The WIP limit holds across clones and machines; the kit counts worktrees per clone only (L4, L7).
- [ ] Agent PRs carry evidence (trace, preview link); turn, retry and budget limits are set in the agent workflow (L8).
- [ ] OIDC and feature flags are set up in your cloud and app (L8).

Modules: L2 adds `mcp` (Context7) and `devcontainer` (sandbox with an opt-in firewall). `mcp-db` (read-only database MCP server) is optional: `--mcp db|none`, `--with mcp-db`, or `bash scripts/sdk add mcp-db`. `--devcontainer` turns on L2. `bash scripts/sdk modules` lists them; re-running setup keeps your choice.

With L2, `.devcontainer/` is committed. setup fills the image and install command from your stack and writes `firewall-allow.txt` for your registry and agent. Machine-local state (`.worktrees/`, `.env*`, `.local/`, `.sdk/`, `.npm-cache/`, `.pnpm-store/`, `.claude/settings.local.json`) is added to `.gitignore` without touching your own lines. How to run the container and turn on the firewall: `specs-driven/PLAYBOOK.md`.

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
| `/sdk:code` | With L6, write failing tests and stop for `tests-approved` before implementing. Without L6, write tests and code together |
| `/sdk:check` | Gates (lint, test, secrets, AC↔test trace) and local review; update the PR |
| Just describe the bug in chat | Any language; a pasted stack trace is fine. The `fix` skill starts on its own, tells you which existing requirement the bug breaks (or asks one short question if unsure), writes a failing repro test and a minimal fix. Small fixes edit code right away, no `plan-approved`: review happens on the PR. `/sdk:fix` is an optional shortcut |
| `/sdk:done` | After merge: archive the change, update specs and the feature map |
| `bash scripts/sdk check` | The same checks from a terminal |

In Codex, ask for the project skills under `.agents/skills/` by name. For example: “Use the `spec-change` skill to plan a password reset link that expires after 15 minutes.” Use `bash scripts/sdk status` to see the next step. The `/prompts:sdk-*` commands are legacy. Kiro prompts are in `.kiro/prompts/`.

## One task end to end

One branch and one PR per task. This example shows the full flow with L6 enabled. Without L6, skip steps 3–4 and write tests and code together in step 5.

1. Chat: `/sdk:new forgot-password: email a reset link valid 15 minutes`. The agent writes the plan and opens a draft PR.
2. GitHub: the owner reads the plan and adds `plan-approved`.
3. Chat: `/sdk:code`. The agent pushes failing tests and stops.
4. GitHub: the owner reads the tests and adds `tests-approved`.
5. Chat: `/sdk:code`. The agent implements until the tests pass. With L6, CI rejects edits to the approved tests.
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
| [docs/diagrams/overview.drawio](https://github.com/orolab-studio/specs-driven-kit/blob/v0.9.0/docs/diagrams/overview.drawio) | Editable source of the guide diagram (diagrams.net) |
| [PLAYBOOK](templates/PLAYBOOK.md) | Technical detail, installed as `specs-driven/PLAYBOOK.md` |
| [GOVERNANCE](GOVERNANCE.md) | Ownership |
| [RELEASING.md](RELEASING.md) | Release pipeline |

Details: [PLAYBOOK](templates/PLAYBOOK.md). Ownership: [GOVERNANCE](GOVERNANCE.md). The plan/archive loop is inspired by OpenSpec ([NOTICE](NOTICE.md)).

## Maintainers

- Work on `develop`; merging `develop` into `main` releases to npm (`fix:` patch, `feat:` minor, `!`/`BREAKING CHANGE` major; `docs:`/`chore:` alone release nothing).
- Repo secret `NPM_TOKEN`: an npm granular token with read and write on the `@orolab` scope.
- Protect `main` and `develop` (PR + `test` check); let GitHub Actions push to both so the release commit and back-merge go through.
- Full release steps, manual fallback, rollback, and token rotation: [RELEASING.md](RELEASING.md).
