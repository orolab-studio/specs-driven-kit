# specs-driven-kit

Stack-agnostic boilerplate for web, API, database, and mobile. One `init` installs L1–L8. One agent per repo: Claude Code, Codex, Kiro, or Cursor.

Not published to npm. Node 18+, no dependencies. The repo is private, so the machine running the command needs read access on GitHub:

```bash
npx --yes github:thiendev2109/specs-driven-kit init --yes --tool claude
```

`--yes` skips prompts. Without `--force`, existing files are kept. `--dry-run` only prints paths. `--areas` defaults to `web,backend,db,mobile`.

After init, fill `<BUILD_CMD>`, `<TEST_CMD>`, and `<LINT_CMD>`, plus `scripts/commands.env`. Set `<OWNER>` and `<OWNER_GITHUB>`.

## What gets installed

Instruction file, rules, skills, `specs-driven/` (plan, EARS, feature map), devcontainer, MCP, worktree scripts, `scripts/guard.sh`, Lefthook, CI, a ruleset sample, and the `agent-ready` and `agent-review` workflows. Details: [templates/PLAYBOOK.md](templates/PLAYBOOK.md). Ownership: [GOVERNANCE.md](GOVERNANCE.md).

## PR review

`.github/workflows/agent-review.yml` runs on every non-draft pull request (`opened`, `synchronize`, `ready_for_review`), before a human review. It reads the `reviewer` skill and the plan under `specs-driven/changes/`, then posts blocking comments only. It also answers `@claude` on PR comments. The same Claude step is installed for every `--tool`. Codex, Kiro, and Cursor do not get a separate review workflow.

Create the secret with `claude setup-token` and store it as the repo secret `CLAUDE_CODE_OAUTH_TOKEN` (Claude Pro, Max, Ultra, Team, or Enterprise). `agent-ready` uses that secret too. An API key is not the template default. Bedrock or Vertex is `use_bedrock` / `use_vertex` on the action instead, and must not be combined with this token. The job permissions match the action's review sample: `contents: read`, `pull-requests: write`, `id-token: write`.

## Daily workflow

issue → `change` → fill the plan (≤ 70 non-empty lines [estimate]) → `Approved-by` → failing tests → implement → review → CI → merge.

| Command | What it does |
| --- | --- |
| `init` | Install everything |
| `change <id> --capability <name>` | Proposal, design, tasks, delta |
| `validate` / `apply` / `archive` | Check the plan, allow code, merge the spec |
| `check` | List missing artifacts |
| `bash scripts/worktree-new.sh <branch>` | One task, one worktree |

## Compared with OpenSpec

The proposal / design / tasks / delta / archive loop is inspired by [OpenSpec](https://github.com/Fission-AI/OpenSpec) (MIT). This kit does not copy their source. It adds the internal L1–L8 playbook and EARS requirements (`REQ-`, `shall`, `AC-`). See [NOTICE.md](NOTICE.md).
