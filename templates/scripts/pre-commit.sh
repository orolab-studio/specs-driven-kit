#!/usr/bin/env bash
# Fast pre-commit: secrets on the staged diff, then format/lint/typecheck when those commands are set.
# Keep it under 30s [estimate] (limits.preCommitSeconds). Full tests run in CI.
set -euo pipefail
started="$(date +%s)"

root="$(git rev-parse --show-toplevel)"
if [[ -f "$root/.worktree.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "$root/.worktree.env"
  set +a
fi
# The agent must not smuggle SDK_ALLOW_TESTS into the hook. CI is the human gate.
unset SDK_ALLOW_TESTS
bash "$root/scripts/guard.sh" commit

run_line() {
  local key="$1"
  local value
  value="$(sed -n "s/^${key}=//p" "$root/scripts/commands.env" | head -n 1)"
  if [[ -z "$value" || "$value" == *"<"* ]]; then
    printf 'notice: skip %s (empty)\n' "$key"
    return 0
  fi
  STAGED_FILES="$(git diff --cached --name-only --diff-filter=ACMR || true)"
  export STAGED_FILES
  bash -lc "$value"
}

run_line FORMAT_CMD
run_line LINT_CMD
run_line TYPECHECK_CMD

budget="$(awk '/^limits:/ { f = 1; next } f && /^[^ ]/ { f = 0 } f && /^  preCommitSeconds:/ { gsub(/[^0-9]/, "", $2); print $2; exit }' "$root/specs-driven/config.yaml" 2>/dev/null || true)"
[[ "$budget" =~ ^[1-9][0-9]*$ ]] || budget=30
took="$(($(date +%s) - started))"
if [[ "$took" -gt "$budget" ]]; then
  printf 'warn: pre-commit took %ss; the budget is %ss (limits.preCommitSeconds). Move slow checks to pre-push or CI.\n' "$took" "$budget" >&2
fi
