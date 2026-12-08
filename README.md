# specs-driven-kit

Kit không gắn stack để team web, API, database, và mobile đạt Level 1–3 của playbook AI-Driven Development. Một agent mỗi repo: Claude Code, Codex, Kiro, hoặc Cursor.

Không publish npm (`private: true`). Node 18+, không dependency. Cài từ git (repo private, máy chạy lệnh cần quyền đọc):

```bash
npx --yes --package git+https://origin.cursor.com/git/shinz-nguyen/specs-driven-kit.git specs-driven-kit init --yes --tool claude --level 1
```

Sau init: điền `<BUILD_CMD>`, `<TEST_CMD>`, `<LINT_CMD>` trong file hướng dẫn, gán `<OWNER>`, xoá Examples không dùng. Đường dẫn module khác mặc định thì thêm `--module-paths web=src/web,backend=services/api`.

## Lệnh

| Lệnh | Việc |
| --- | --- |
| `init` | File hướng dẫn, rule, skill, `specs-driven/` |
| `change <id> --capability <name>` | Proposal, design, tasks, delta |
| `validate [id]` | EARS, heading, độ dài plan |
| `apply <id>` | Cho phép code. Level 3 cần `Approved-by` |
| `archive <id>` | Gộp delta vào `specs-driven/specs/` |
| `check` | Artifact L1–L3. `--level 2` để ép ngưỡng |

`--yes` không hỏi. Thiếu `--force` thì không ghi đè. `--dry-run` chỉ in đường dẫn. `--areas` mặc định là `web,backend,db,mobile`. `--level` mặc định 1; level sau gồm level trước.

Quy ước trong repo đích: `specs-driven/PLAYBOOK.md`. Ownership: [GOVERNANCE.md](GOVERNANCE.md).

## Level

Số playbook là mục tiêu, đánh dấu [estimate]. Lên level sau khi cổng hiện tại qua.

**L1.** PR có agent trong ≤ 1 ngày [estimate]. Comment convention < 1 mỗi PR [estimate]. Instruction đã cắt, rule có `Lỗi cần chặn`, vài skill, một owner, mọi sửa file agent qua PR.

- [ ] Instruction không phải bản sao README
- [ ] Rule không trái instruction
- [ ] `description` của skill nói khi dùng và khi không
- [ ] Đúng một agent, `<OWNER>` đã gán

**L2.** Build xanh trong sandbox < 1 giờ [estimate]. Lỗi lặp mà rule đã có = 0. Devcontainer dùng `<CI_IMAGE>` của CI, không secret. MCP least privilege. Một task một session. iOS Simulator ở host macOS; Android emulator ở host.

- [ ] Image sandbox trùng CI
- [ ] Không có credential production
- [ ] MCP không dùng đã gỡ sau sprint

**L3.** PR phải thiết kế vòng hai < 10% [estimate]. PR nhiều file có plan đã approve = 100% [estimate]. Plan (proposal + design) ≤ 70 dòng không trống [estimate]. Người ghi `Approved-by` trước `apply`.

- [ ] Reviewer đoán được diff từ plan
- [ ] Diff không thêm file ngoài design

Chi tiết L2/L3: [templates/PLAYBOOK.md](templates/PLAYBOOK.md). Mẫu instruction (một file, init bọc theo tool): [templates/instruction.md](templates/instruction.md). Ví dụ lệnh đã điền nằm trong mục Examples của file đó.

## So với OpenSpec

Hình change (proposal, design, tasks, delta, archive) và skill theo tool lấy cảm hứng từ [OpenSpec](https://github.com/Fission-AI/OpenSpec) (MIT, Fission AI). Kit này không copy source của họ. Khác: thư mục `specs-driven/`, lệnh gọn, gate Level 1–3, requirement EARS (`REQ-`, `shall`, `AC-`), bốn tool, không profile/stores/telemetry. Xem [NOTICE.md](NOTICE.md).
