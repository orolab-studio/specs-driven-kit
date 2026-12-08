#!/usr/bin/env bash
# CI: lint/type/test nếu đã điền lệnh. Secret scan là gitleaks-action trong workflow.
# Chặn suppression mới,
# chặn sửa test đã có trên base, chặn đổi lint config khi thiếu label lint-config-approved.
# Heuristic test: path chứa test/spec và đã tồn tại trên BASE_REF thì fail. File test mới thì được.
set -u
set -o pipefail

root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$root" || exit 1

run_cmd() {
  local label="$1"
  local value="$2"
  local placeholder="$3"
  if [[ -z "$value" || "$value" == "$placeholder" ]]; then
    printf 'skip %s\n' "$label"
    return 0
  fi
  bash -lc "$value"
}

env_file="$root/scripts/commands.env"
read_env() {
  local key="$1"
  if [[ ! -f "$env_file" ]]; then
    printf ''
    return 0
  fi
  sed -n "s/^${key}=//p" "$env_file" | head -n 1
}

run_cmd lint "${LINT_CMD:-$(read_env LINT_CMD)}" "<LINT_CMD>"
run_cmd typecheck "${TYPECHECK_CMD:-$(read_env TYPECHECK_CMD)}" "<TYPECHECK_CMD>"
run_cmd test "${TEST_CMD:-$(read_env TEST_CMD)}" "<TEST_CMD>"

base="${BASE_REF:-}"
if [[ -z "$base" ]] || ! git rev-parse --verify "$base" >/dev/null 2>&1; then
  printf 'không có BASE_REF, bỏ qua diff gates\n'
  exit 0
fi

diff="$(git diff -U0 "${base}...HEAD" || true)"
added="$(printf '%s\n' "$diff" | grep -E '^\+' | grep -vE '^\+\+\+' || true)"
if printf '%s\n' "$added" | grep -E -q 'eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|noqa|nolint'; then
  printf 'suppression mới\n' >&2
  exit 1
fi

names="$(git diff --name-only "${base}...HEAD" || true)"
while IFS= read -r file; do
  [[ -z "$file" ]] && continue
  case "$file" in
    *test* | *spec*)
      if git cat-file -e "${base}:${file}" 2>/dev/null; then
        printf 'sửa test đã có: %s\n' "$file" >&2
        exit 1
      fi
      ;;
  esac
done <<< "$names"

if printf '%s\n' "$names" | grep -E -q '(^|/)(eslint\.config\.|tsconfig.*\.json|\.eslintrc|ruff\.toml|lefthook\.yml)'; then
  labels="${PR_LABELS:-}"
  if [[ "$labels" != *lint-config-approved* ]]; then
    printf 'đổi lint config chưa có label lint-config-approved\n' >&2
    exit 1
  fi
fi
