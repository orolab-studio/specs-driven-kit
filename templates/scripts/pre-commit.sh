#!/usr/bin/env bash
# Fast pre-commit: secrets on the staged diff, then format/lint/typecheck when those commands are set.
# Keep it under 30s [estimate]. Full tests run in CI.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
# The agent must not smuggle SDK_ALLOW_TESTS into the hook. CI is the human gate.
unset SDK_ALLOW_TESTS
bash "$root/scripts/guard.sh" commit

run_line() {
  local key="$1"
  local value
  value="$(sed -n "s/^${key}=//p" "$root/scripts/commands.env" | head -n 1)"
  if [[ -z "$value" || "$value" == *"<"* ]]; then
    printf 'skip %s\n' "$key"
    return 0
  fi
  bash -lc "$value"
}

run_line FORMAT_CMD
run_line LINT_CMD
run_line TYPECHECK_CMD
