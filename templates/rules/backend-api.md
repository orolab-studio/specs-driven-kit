# Backend / API

**Lỗi cần chặn:** endpoint mới thiếu validate input, thiếu kiểm tra quyền, hoặc lệch contract đã ghi trong spec.

- Mỗi endpoint mới có validate input và một nhánh lỗi rõ (status + body).
- Kiểm tra quyền ở server. Không tin dữ liệu từ client để quyết định quyền.
- Contract (path, field, mã lỗi) phải khớp `specs-driven/specs/` hoặc delta của change.
- Không log credential, token, hoặc payload nhạy cảm.
