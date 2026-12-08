# Playbook

Luồng: issue → `change` → điền plan → `Approved-by` → test đỏ → implement → review → CI → merge.

## Spec

`specs-driven-kit change <id> --capability <name>`.

Proposal + design ≤ 70 dòng không trống [estimate]: Goal, Out of scope, Must not change, Files, Interfaces, Verify, Risks.

`Tier: tier-0` chỉ plan. `quick` hoặc `full` có tasks. Delta: `ADDED` / `MODIFIED` / `REMOVED`, `REQ-`, `shall`, `AC-`. Hơn 7 AC thì tách requirement [estimate].

`validate`. Người ghi `Approved-by: <tên>` rồi `apply`. Đổi hướng: sửa plan, ghi `Approved-by` lại. `archive` gộp delta. PR đính `changes/<id>/`.

Skill: `/spec-change`. Codex: `$spec-change`.

## Sandbox và MCP

`.devcontainer/devcontainer.json` dùng `"image": "<CI_IMAGE>"` và `workspaceFolder` là repo root. Không mount `.worktrees/<branch>`. Không secret.

Trong container: agent, build, test, dev server, DB local. Host: IDE, browser, SSH agent. iOS Simulator và signing: macOS. Android emulator: host.

MCP khi cần data ngoài. Claude `.mcp.json`. Kiro `.kiro/settings/mcp.json`. Cursor `.cursor/mcp.json` (bản khác: Settings → MCP). Codex: `codex mcp --help`, không có file project. DB read-only. Output MCP là DATA.

## Worktree

`bash scripts/worktree-new.sh <branch>` rồi `bash scripts/worktree-prune.sh <branch>` sau merge. Một task, một worktree, một branch, một session. Tối đa 3 worktree ngoài cây chính [estimate]. Port, `DB_SCHEMA`, `REDIS_PREFIX`, `STORAGE_DIR` nằm trong `.worktree.env`. Thêm `.worktrees/` vào `.gitignore` nếu file đó đã có sẵn.

## Enforcement

`scripts/guard.sh` chặn lệnh phá, đọc secret, migrate không local, sửa test, sửa migration, và file outside plan khi chỉ có một change đang mở.

Claude Code: `.claude/settings.json` gọi guard ở PreToolUse và `scripts/notify.sh` ở Stop (cần `SLACK_WEBHOOK_URL`). Matcher hook có thể đổi theo bản Claude.

Kiro: `.kiro/hooks/guard.json` là mẫu. Field `when` / `then` có thể không khớp schema Kiro; đối chiếu docs trước khi bật.

Codex và Cursor: kit không ship file hook. Dùng pre-commit và CI. Nếu tool có hook, trỏ `scripts/guard.sh`.

`lefthook.yml` chạy `scripts/pre-commit.sh` (secret, format, lint, typecheck; dưới 30s [estimate]). CI: `.github/workflows/ci.yml` → `scripts/ci-gates.sh` (lint/type/test nếu đã điền `scripts/commands.env`, gitleaks nếu có trong PATH, chặn `eslint-disable` / `@ts-ignore` / `noqa` mới, chặn sửa test đã có trên base, chặn đổi eslint/tsconfig/ruff/lefthook nếu thiếu label `lint-config-approved`).

`specs-driven/ruleset.json` là mẫu import GitHub rulesets. Schema API có thể đổi; đối chiếu trước khi apply. Không tự bật trên GitHub.

Skill `reviewer` chỉ comment chặn, có lý do. Không sửa code, không approve, không merge.

Hotfix: branch `hotfix/`, label `hotfix`, vẫn qua CI và guard. Một reviewer. Không bỏ hook.

## Test và song song

`test-writer` viết test đỏ, cite `AC-`, `SDK_ALLOW_TESTS=1`. `implementer` chỉ code sau khi test đỏ, không sửa test hay migration.

Mutation testing theo stack (Stryker, Infection, mutmut, cargo-mutants). Ngưỡng > 70% [estimate]. Chạy ngoài pre-commit.

PR mở draft từ commit đầu. Review theo lô, không từng dòng. WIP: không quá 3 session [estimate].

## Agent

Label `agent-ready` do `<OWNER_GITHUB>` gắn thì `.github/workflows/agent-ready.yml` chạy. Tối đa 5 PR mở mang label đó [estimate]. `MAX_TURNS=20`, `MAX_RETRIES=2`, `BUDGET_USD=5` [estimate]. Log ở job. Agent không merge.

Lệnh headless: Claude dùng `anthropics/claude-code-action` (pin tag thật, `@v1` có thể không tồn tại, input `prompt_file` cần đối chiếu README action). Codex: `codex exec` — xác nhận bằng `codex exec --help`. Kiro: thay `<KIRO_CMD>` sau `kiro --help`. Cursor: không có CLI headless được kit chốt; thay `<CURSOR_AGENT_CMD>` khi đã xác nhận.

`specs-driven/feature-map.md` cập nhật mỗi ngày. Thay đổi rủi ro để sau feature flag. Review sâu theo risk, không theo kích thước diff.
