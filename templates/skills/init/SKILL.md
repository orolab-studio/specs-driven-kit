---
name: init
description: Run once after install. Scan the project and fill only blank kit values. Never change a value that is already set, and never set the owner.
---
<!-- specs-driven-kit:managed -->

# init

1. Scan: manifests (`package.json` + lockfile, `pyproject.toml`/`requirements*.txt`, `go.mod`, `pom.xml`/`build.gradle*`, `composer.json`, `Gemfile`, `pubspec.yaml`), `Makefile`/`justfile`, existing CI under `.github/workflows/`, the folder layout, `README`/`CONTRIBUTING`, and lint/format configs.
2. Commands and modules: write only through `bash scripts/sdk fill KEY=VALUE ...` (keys: `BUILD_CMD`, `TEST_CMD`, `LINT_CMD`, `FORMAT_CMD`, `TYPECHECK_CMD`, `modules.web|backend|db|mobile`). It skips values that are already set. `FORMAT_CMD` must be check-only. Run each cheap command once (lint, typecheck, a fast test) before filling it; leave it blank if it fails. Put `MUTATION_CMD`/`BOUNDARY_CMD` ideas in the report, not in the file.
2b. Selection and sandbox: read `specs-driven/config.yaml` (`tools`, `platforms`, `areas`). If the scan shows a platform the repo does not have (for example no mobile app, no backend), do not keep its files: ask the human, then run `bash scripts/sdk setup --yes --platform <frontend|backend|fullstack|mobile>`, and for a tool the human does not use `bash scripts/sdk setup --yes --exact --tool <tools to keep>`. setup removes only unedited kit files of unselected tools and platforms, and prints `kept` for edited ones: report those and let the human decide, never delete them yourself. Fill any `<CI_IMAGE>`, `<INSTALL_CMD>`, `<REPO_NAME>` still left in `.devcontainer/devcontainer.json` with `bash scripts/sdk fill CI_IMAGE=... INSTALL_CMD=...` (image that matches the stack, the install command from the lockfile), and delete hosts from `.devcontainer/firewall-allow.txt` that the stack does not use.
3. Rules and `AGENTS.md`: inside the kit block, replace `<...>` layout placeholders with real module paths and delete lines for modules the repo does not have, and delete the rules file or spec template of any platform the repo does not have (only if it is still the unedited kit text). Add up to five detected conventions per rules file (naming, error handling, API calls, test location). Keep existing text.
4. `REVIEW.md`: only if it is still the kit sample, replace the sample rules with project rules you found (lint configs, CONTRIBUTING, repeated review comments).
5. Baseline specs: for each existing feature with no spec, write `specs-driven/specs/<capability>/spec.md` with `Status: baseline` and EARS requirements (`When <trigger>, the system shall <response>.`) that describe current behavior. Do not invent behavior. Then run `bash scripts/sdk map` to regenerate the feature map.
6. Owner: never write it. Propose a login from `git remote get-url origin`, `CODEOWNERS`, or `git log -s --format=%ae`, then print for the human: `bash scripts/sdk setup --owner <login>` (fills only `<OWNER>` placeholders in config, CODEOWNERS, GOVERNANCE, PLAYBOOK).
7. Report: filled, left blank and why, the owner command, next step `/sdk:new <id>`.
