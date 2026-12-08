# Web frontend

**Lỗi cần chặn:** agent tạo component hoặc state mới khi module đã có pattern tương đương, hoặc bỏ qua a11y đang dùng.

- Đọc UI hiện có trong `<MODULE_PATH>` trước khi thêm component.
- Dùng component, token, và cách giữ state đã có. Không thêm thư viện UI mới trong một change nếu chưa ghi trong design.
- Giữ text, focus, và tên accessible đi cùng thay đổi giao diện.
- Không gọi API production và không nhúng secret vào bundle frontend.
