#!/usr/bin/env bash
# Pre-commit nhanh: secret trên diff staged, rồi format/lint/typecheck nếu lệnh đã điền.
# Giữ dưới 30s [estimate]. Test đầy đủ nằm ở CI.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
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
