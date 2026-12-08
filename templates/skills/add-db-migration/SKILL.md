---
name: add-db-migration
description: Add a NEW migration when a table, column, or index changes. Use when the user says migration or schema. Do not edit a migration that has already been applied. Do not use for an API handler or UI.
---
<!-- specs-driven-kit:managed -->

# add-db-migration

1. Find the existing migration directory. Add a new file. Do not edit an old file.
2. Put the schema change and, if needed, the data move in that new file.
3. Run `<MIGRATE_CMD>` against a local DB. Do not point at production.
4. Name the changed table or column in the design.

Examples, only if the repo already uses that tool:

- Plain SQL: `db/migrations/<UTCSTAMP>_<name>.sql`
- Prisma: `prisma migrate dev --name <name>`
- Go goose: `goose create <name> sql`
