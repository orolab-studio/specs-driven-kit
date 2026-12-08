---
name: add-api-endpoint
description: Thêm một endpoint HTTP trong API (route, validate input, mã lỗi, test contract). Dùng khi người dùng xin API hoặc route mới. Không dùng cho migration DB, UI web, hay screen mobile.
---
<!-- specs-driven-kit:managed -->

# add-api-endpoint

1. Contract nằm trong delta `REQ-` trước khi sửa code nếu change đụng nhiều file.
2. Thêm route trong `<API_ROOT>`. Validate input. Trả lỗi rõ khi input sai hoặc khi thiếu quyền.
3. Không log body có secret.
4. Thêm test gọi route (status và field chính).

Ví dụ, chỉ khi repo đã dùng stack đó:

- Node: handler trong `apps/api`, test bằng `node --test` hoặc `npm test`.
- Go: `http.Handler` trong `apps/api`, `go test ./apps/api/`.
