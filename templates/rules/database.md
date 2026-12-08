# Database / migrations

**Lỗi cần chặn:** sửa file migration đã apply trên môi trường dùng chung.

- Schema đổi bằng một file migration mới. Không sửa migration cũ.
- Migration phải chạy được một chiều bằng `<MIGRATE_CMD>` và có cách kiểm tra (`<TEST_CMD>` hoặc một query đọc).
- Không drop cột hoặc bảng còn người dùng nếu design chưa ghi bước chuyển dữ liệu.
- Credential DB trong sandbox là read-only hoặc DB local. Không trỏ production.
