# Contributing

Work on a branch from `develop`, open a PR into `develop` with a Conventional Commit title (`feat:`, `fix:`, `docs:` …), and run `npm test`. Releases are described in [RELEASING.md](RELEASING.md).

## Adding an optional module

Optional modules are off by default and live in one registry: `src/modules.js`. Setup prompts, the `--with` / `--without` / `--<id>` / `--no-<id>` flags, the plan, pruning, `sdk check`, doctor, and `sdk modules | add | remove` all read it. To add a module:

1. Put its templates under `templates/<id>/`.
2. Add an entry to `MODULES` in `src/modules.js`:
   - `id`, `label` (shown in the setup prompt), `description` (shown by `sdk modules`)
   - `touches`: the files or settings entries it adds, for docs and `sdk modules`
   - `files(ctx)`: returns `[{ rel, content, executable? }]` for the selected tools and platforms (`ctx` has `dir`, `tools`, `platforms`, `areas`, `sandbox`)
   - `check(ctx)` and `offCheckIds`: check items when on; the ids listed in `offCheckIds` report `n/a` when off
   - optional `doctor(ctx)` / `offDoctor`, `readFiles(ctx)` (scanned for placeholders and secrets), and `flag` for a value flag such as `--mcp db|none`
3. Add a test that runs `sdk add <id>`, `sdk remove <id>`, then `sdk add <id>` again (see `test/modules.test.js`).

Nothing else needs to change. Pruning removes the module's files when it is turned off, but only files the kit wrote and nobody edited (hashes in `specs-driven/manifest.json`). Edited files are kept and listed as `kept`.
