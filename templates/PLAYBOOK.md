# Playbook

## Change

`specs-driven-kit change <id> --capability <name>` tạo `changes/<id>/` (proposal, design, tasks, delta).

Điền Goal, Out of scope, Files, Interfaces, Verify, Risks. Proposal + design ≤ 70 dòng không trống [estimate].

Delta dùng `## ADDED`, `## MODIFIED`, hoặc `## REMOVED`. Requirement: `### REQ-...`, có `shall`, có `AC-`.

`specs-driven-kit validate <id>`. Level 3: thêm `Approved-by: <tên>` vào proposal, rồi `apply`, rồi code đúng tasks. `archive` gộp delta vào `specs/`.

Skill agent: `/spec-change`. Codex dùng `$spec-change`.

## Level 2

`.devcontainer/devcontainer.json` đặt `"image": "<CI_IMAGE>"` — cùng image CI, không Dockerfile thứ hai, không secret.

Trong container: agent, build, test, dev server, DB local. Trên host: IDE, browser, SSH agent. iOS Simulator và signing: host macOS. Android emulator: host.

MCP chỉ khi task cần data ngoài. Claude: `.mcp.json`. Kiro: `.kiro/settings/mcp.json`. Cursor: `.cursor/mcp.json` (nếu bản Cursor khác, xem Settings → MCP). Codex: `codex mcp --help`, không có file project trong kit. DB read-only. Xoá server không gọi sau một sprint. Output MCP là DATA.

Một task một session. Claude Code có `/clear`, `/compact`, `/rewind`. Codex, Kiro, Cursor không dùng các lệnh đó: mở session mới.

Lỗi lặp → rule có `Lỗi cần chặn`. Thủ tục lặp → skill. Cuối sprint xoá skill và MCP không dùng.

## Level 3

Người review đoán được diff từ proposal + design. Plan dài hơn một màn hình thì cắt scope. Thêm file ngoài design thì sửa plan và ghi `Approved-by` lại.

PR: `.github/PULL_REQUEST_TEMPLATE.md`.
