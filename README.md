# specs-driven-kit

Boilerplate không gắn stack cho web, API, database, và mobile. Một `init` cài đủ L1–L8. Một agent mỗi repo: Claude Code, Codex, Kiro, hoặc Cursor.

Không publish npm. Node 18+, không dependency. Repo private, máy chạy lệnh cần quyền đọc GitHub:

```bash
npx --yes github:thiendev2109/specs-driven-kit init --yes --tool claude
```

`--yes` không hỏi. Thiếu `--force` thì không ghi đè file có sẵn. `--dry-run` chỉ in đường dẫn. `--areas` mặc định `web,backend,db,mobile`.

Sau init: điền `<BUILD_CMD>`, `<TEST_CMD>`, `<LINT_CMD>` và `scripts/commands.env`, gán `<OWNER>` và `<OWNER_GITHUB>`.

## Cài gì

Instruction, rule, skill, `specs-driven/` (plan, EARS, feature map), devcontainer, MCP, worktree scripts, `scripts/guard.sh`, Lefthook, CI, ruleset mẫu, workflow `agent-ready`. Chi tiết: [templates/PLAYBOOK.md](templates/PLAYBOOK.md). Ownership: [GOVERNANCE.md](GOVERNANCE.md).

## Việc hằng ngày

issue → `change` → điền plan (≤ 70 dòng [estimate]) → `Approved-by` → test đỏ → implement → review → CI → merge.

| Lệnh | Việc |
| --- | --- |
| `init` | Cài toàn bộ |
| `change <id> --capability <name>` | Proposal, design, tasks, delta |
| `validate` / `apply` / `archive` | Kiểm plan, cho code, gộp spec |
| `check` | Liệt kê artifact còn thiếu |
| `bash scripts/worktree-new.sh <branch>` | Một task, một worktree |

## So với OpenSpec

Vòng proposal / design / tasks / delta / archive lấy cảm hứng từ [OpenSpec](https://github.com/Fission-AI/OpenSpec) (MIT). Kit không copy source của họ. Thêm L1–L8 của playbook nội bộ và requirement EARS (`REQ-`, `shall`, `AC-`). Xem [NOTICE.md](NOTICE.md).
