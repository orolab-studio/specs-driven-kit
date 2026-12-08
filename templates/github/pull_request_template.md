<!-- specs-driven-kit:managed -->

## Change

- Id: `<id>`
- Plan: `specs-driven/changes/<id>/`
- `Approved-by` trong proposal.md

## Checklist

- [ ] Plan đã approve trước khi code (level 3), hoặc diff một câu và không cần plan
- [ ] Diff chỉ đụng file đã ghi trong design
- [ ] `specs-driven-kit validate <id>` OK
- [ ] `<TEST_CMD>` xanh

Người review phải đoán được diff từ plan trước khi đọc code. Nếu không đoán được, đóng PR và sửa plan.
