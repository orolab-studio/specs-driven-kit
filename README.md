# specs-driven-kit

Stack-agnostic boilerplate for web, API, database, and mobile. One `init` installs L1–L8. One agent per repo: Claude Code, Codex, Kiro, or Cursor.

Not published to npm. Node 18+, no dependencies. The repo is private, so the machine running the command needs read access on GitHub:

## Requirements

Claude Code (or Codex, Kiro, or Cursor), git, and the GitHub CLI logged in (`gh auth login`). Also jq, gitleaks, and Lefthook (`brew install jq gitleaks lefthook` on macOS). `specs-driven-kit doctor` checks them and asks before installing. `--yes` installs on a terminal. CI and non-TTY runs never install. `doctor` exits non-zero while a required tool is missing.

## Four layers

| Layer | Tool | Blocks |
| --- | --- | --- |
| 1 Agent hooks | `.claude/settings.json` and the other tools' hook files | reading env files, `rm -rf`, force push, skipping git hooks |
| 2 Git hooks | Lefthook | format, lint, type, test, and secrets before commit and push |
| 3 CI | GitHub Actions | the same checks, plus build, Semgrep, and Dependency Review or OSV-Scanner |
| 4 Merge policy | GitHub ruleset | merging before CI is green or without a human approval |

CODEOWNERS forces an owner review on instruction, hook, workflow, and `specs-driven` config changes. CI rejects new linter suppression comments. OSV-Scanner is the documented alternative to Dependency Review. `require_last_push_approval` is false so a solo owner is not locked out.

```bash
npx --yes github:thiendev2109/specs-driven-kit init --yes --tool claude
```

`--yes` skips prompts. Without `--force`, existing files are kept. `--dry-run` only prints paths. `--areas` defaults to `web,backend,db,mobile`. `--tool` is one name, or a comma list (`claude,codex`). The first name is the primary agent. Instructions live in `AGENTS.md`. `CLAUDE.md` only imports `@AGENTS.md`. Skills live in `skills/` and are linked into each tool.

After init, fill `<BUILD_CMD>`, `<TEST_CMD>`, and `<LINT_CMD>`, plus `scripts/commands.env`. Set `<OWNER>` and `<OWNER_GITHUB>`. `check` fails while those placeholders are still in the instruction file, governance, config, CODEOWNERS, the devcontainer, or `commands.env`.

Create `CLAUDE_CODE_OAUTH_TOKEN` with `claude setup-token` (Claude Pro, Max, Ultra, Team, or Enterprise) and store it as a repo secret. `agent-ready` and `agent-review` both use it. An API key is not the template default.

Apply the branch ruleset once, after replacing `<OWNER>` and `<REPO>`:

`gh api --method POST -H "Accept: application/vnd.github+json" repos/<OWNER>/<REPO>/rulesets --input specs-driven/ruleset.json`

## What gets installed

Instruction file, rules, skills, `specs-driven/` (plan, EARS, feature map), devcontainer, MCP, worktree scripts, `scripts/guard.sh`, Lefthook, CI, a ruleset sample, and the `agent-ready` and `agent-review` workflows. Details: [templates/PLAYBOOK.md](templates/PLAYBOOK.md). Ownership: [GOVERNANCE.md](GOVERNANCE.md).

## PR review

`.github/workflows/agent-review.yml` runs on every non-draft pull request (`opened`, `synchronize`, `ready_for_review`), before a human review. It reads the `reviewer` skill and the plan under `specs-driven/changes/`, then posts blocking comments only. It also answers `@claude` on PR comments. The same Claude step is installed for every `--tool`. Codex, Kiro, and Cursor do not get a separate review workflow. Actions are pinned to commit SHAs. Bedrock or Vertex is `use_bedrock` / `use_vertex` on the action and must not be combined with the OAuth token. Review job permissions: `contents: read`, `pull-requests: write`, `id-token: write`. `agent-ready` keeps `contents: write` so the agent can push its own branch. The devcontainer does not mount an SSH agent. Set `SDK_FIREWALL=1` to turn on the optional default-deny egress script.

## Daily workflow

issue → `change` → fill the plan (≤ 70 non-empty lines [estimate]) → `Approved-by` → failing tests → implement → review → CI → merge.

| Command | What it does |
| --- | --- |
| `init` | Install everything |
| `change <id> --capability <name>` | Proposal, design, tasks, delta |
| `validate` / `apply` / `archive` | Check the plan, allow code, merge the spec |
| `check` | List missing artifacts |
| `doctor` | Check required CLIs and ask before installing |
| `bash scripts/worktree-new.sh <branch>` | One task, one worktree |

## Compared with OpenSpec

The proposal / design / tasks / delta / archive loop is inspired by [OpenSpec](https://github.com/Fission-AI/OpenSpec) (MIT). This kit does not copy their source. It adds the internal L1–L8 playbook and EARS requirements (`REQ-`, `shall`, `AC-`). See [NOTICE.md](NOTICE.md).
