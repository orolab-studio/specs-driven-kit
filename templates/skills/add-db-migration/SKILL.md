---
name: add-db-migration
description: Tạo một migration MỚI khi đổi bảng, cột, hoặc index. Dùng khi người dùng nói migration hoặc schema. Không sửa file migration đã apply. Không dùng cho API handler hay UI.
---
<!-- specs-driven-kit:managed -->

# add-db-migration

1. Tìm thư mục migration hiện có. Thêm một file mới. Không edit file cũ.
2. Viết thay đổi schema và, nếu cần, bước chuyển dữ liệu trong cùng file mới.
3. Chạy `<MIGRATE_CMD>` trên DB local. Không trỏ connection production.
4. Nêu trong design bảng hoặc cột nào đổi.

Ví dụ, chỉ khi repo đã dùng công cụ đó:

- SQL thuần: `db/migrations/<UTCSTAMP>_<name>.sql`
- Prisma: `prisma migrate dev --name <name>`
- Go goose: `goose create <name> sql`
