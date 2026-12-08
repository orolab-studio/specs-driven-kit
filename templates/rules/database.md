# Database / migrations

**Error this prevents:** editing a migration that has already been applied on a shared environment.

- Change schema with a new migration file. Do not edit an old one.
- The migration must apply once via `<MIGRATE_CMD>` and be checkable (`<TEST_CMD>` or a read query).
- Do not drop a column or table that is still in use unless the design includes the data move.
- Sandbox DB credentials are read-only or local. Do not point at production.
