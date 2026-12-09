---
name: init
description: Run once after install. Scan the project and fill only blank kit values. Never change a value that is already set, and never set the owner.
---
<!-- specs-driven-kit:managed -->

# init

1. Scan: manifests (`package.json` + lockfile, `pyproject.toml`/`requirements*.txt`, `go.mod`, `pom.xml`/`build.gradle*`, `composer.json`, `Gemfile`, `pubspec.yaml`), `Makefile`/`justfile`, existing CI under `.github/workflows/`, the folder layout, `README`/`CONTRIBUTING`, and lint/format configs.
2. Commands and modules: write only through `bash scripts/sdk fill KEY=VALUE ...` (keys: `BUILD_CMD`, `TEST_CMD`, `LINT_CMD`, `FORMAT_CMD`, `TYPECHECK_CMD`, `modules.web|backend|db|mobile`). It skips values that are already set. `FORMAT_CMD` must be check-only. Run each cheap command once (lint, typecheck, a fast test) before filling it; leave it blank if it fails. Put `MUTATION_CMD`/`BOUNDARY_CMD` ideas in the report, not in the file.
3. Rules and `AGENTS.md`: inside the kit block, replace `<...>` layout placeholders with real module paths and delete lines for modules the repo does not have. Add up to five detected conventions per rules file (naming, error handling, API calls, test location). Keep existing text.
4. `REVIEW.md`: only if it is still the kit sample, replace the sample rules with project rules you found (lint configs, CONTRIBUTING, repeated review comments).
5. Baseline specs: for each existing feature with no spec, write `specs-driven/specs/<capability>/spec.md` with `Status: baseline` and EARS requirements (`When <trigger>, the system shall <response>.`) that describe current behavior. Do not invent behavior. Then run `bash scripts/sdk map` to regenerate the feature map.
6. Owner: never write it. Propose a login from `git remote get-url origin`, `CODEOWNERS`, or `git log -s --format=%ae`, then print for the human: `bash scripts/sdk setup --owner <login>` (fills only `<OWNER>` placeholders in config, CODEOWNERS, GOVERNANCE, PLAYBOOK).
7. Report: filled, left blank and why, the owner command, next step `/sdk:new <id>`.
