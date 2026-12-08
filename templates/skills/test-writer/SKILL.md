---
name: test-writer
description: Viết test đỏ trước, mỗi test cite AC- của change đang làm. Dùng khi Tier là quick hoặc full và chưa có test cho requirement. Không implement production. Không dùng cho Tier tier-0.
---
<!-- specs-driven-kit:managed -->

# test-writer

1. Đọc delta. Mỗi test ghi id `AC-` nó chứng minh.
2. `SDK_ALLOW_TESTS=1` rồi thêm file test mới. Không sửa test đã có trên nhánh chính.
3. Chạy `<TEST_CMD>` và xem fail vì behavior còn thiếu.
4. Dừng. Không viết production code.
