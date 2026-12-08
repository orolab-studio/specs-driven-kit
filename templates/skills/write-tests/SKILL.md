---
name: write-tests
description: Viết hoặc sửa test cho behavior vừa đổi. Dùng khi cần test, spec fail, hoặc repro một bug. Không dùng để thêm endpoint, migration, hay screen mới nếu chưa có test chỉ ra behavior đó.
---
<!-- specs-driven-kit:managed -->

# write-tests

1. Đọc `<TEST_CMD>` trong file hướng dẫn. Không bịa runner.
2. Một test, một behavior. Tên nói điều người dùng thấy.
3. Chạy đúng test đó và xem nó fail vì behavior còn thiếu, rồi mới sửa code cho xanh.
4. Không đổi production ngoài phần test buộc phải có.

Ví dụ lệnh, chỉ dùng nếu repo đã theo stack đó:

- JS/TS: `npm test -- health.test.js`
- Go: `go test ./apps/api/ -run TestHealth`
- Mobile: `flutter test test/health_test.dart` hoặc `npm test` cho React Native unit test
