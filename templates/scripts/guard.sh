#!/usr/bin/env bash
# Chặn lệnh phá, đọc secret, sửa test/migration, và file ngoài plan.
# Cách gọi: guard.sh edit <path> | bash <cmd> | commit | claude | kiro
# Heuristic. Claude/Kiro stdin là JSON hook; field có thể đổi theo bản tool.
set -u

block() {
  printf 'blocked: %s\n' "$1" >&2
  exit 1
}

is_test_path() {
  case "$1" in
    *test* | *spec*) return 0 ;;
    *) return 1 ;;
  esac
}

is_migration_path() {
  case "$1" in
    *migrat*) return 0 ;;
    *) return 1 ;;
  esac
}

check_edit() {
  local path="$1"
  if is_test_path "$path" && [[ "${SDK_ALLOW_TESTS:-}" != 1 ]]; then
    block "test edit $path"
  fi
  if is_migration_path "$path" && [[ "${SDK_ALLOW_MIGRATIONS:-}" != 1 ]]; then
    block "migration edit $path"
  fi
  case "$path" in
    specs-driven/* | scripts/*) return 0 ;;
  esac
  local change="${SPEC_CHANGE:-}"
  local design=""
  if [[ -n "$change" ]]; then
    design="specs-driven/changes/${change}/design.md"
  else
    local found=()
    local dir
    for dir in specs-driven/changes/*; do
      [[ "$dir" == "specs-driven/changes/archive" ]] && continue
      [[ -f "$dir/design.md" ]] && found+=("$dir/design.md")
    done
    if [[ "${#found[@]}" -eq 1 ]]; then
      design="${found[0]}"
    fi
  fi
  if [[ -n "$design" && -f "$design" ]]; then
    if ! grep -F -q -- "$path" "$design"; then
      block "outside plan $path"
    fi
  fi
}

check_bash() {
  local cmd="$1"
  if [[ "$cmd" =~ rm[[:space:]]+-rf[[:space:]]+/ ]] || [[ "$cmd" =~ mkfs ]] || [[ "$cmd" =~ dd[[:space:]]+if= ]]; then
    block "destructive command"
  fi
  if [[ "$cmd" =~ \|(bash|sh)[[:space:]]*$ ]] || [[ "$cmd" =~ curl[^|]*\|[[:space:]]*(ba)?sh ]]; then
    block "pipe to shell"
  fi
  if [[ "$cmd" =~ (^|[[:space:]])(cat|less|head|tail)[[:space:]]+.*(\.env|id_rsa|credentials) ]]; then
    block "secret read"
  fi
  if [[ "$cmd" =~ migrat ]]; then
    local url="${DATABASE_URL:-}"
    if [[ "$cmd" =~ (amazonaws|production|prod\.) ]] || [[ -n "$url" && ! "$url" =~ (localhost|127\.0\.0\.1) ]]; then
      block "non-local migration"
    fi
  fi
}

check_commit() {
  local diff
  diff="$(git diff --cached -U0 2>/dev/null || true)"
  local added
  added="$(printf '%s\n' "$diff" | grep -E '^\+' | grep -vE '^\+\+\+' || true)"
  if printf '%s\n' "$added" | grep -E -q 'AKIA[0-9A-Z]{16}|BEGIN (RSA |OPENSSH )?PRIVATE KEY'; then
    block "secret in commit"
  fi
}

mode="${1:-}"
case "$mode" in
  edit) check_edit "${2:-}" ;;
  bash) check_bash "${2:-}" ;;
  commit) check_commit ;;
  claude | kiro)
    input="$(cat || true)"
    tool="$(printf '%s' "$input" | sed -n 's/.*"tool_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
    case "$tool" in
      Bash)
        cmd="$(printf '%s' "$input" | sed -n 's/.*"command"[[:space:]]*:[[:space:]]*"\(.*\)".*/\1/p' | head -n 1)"
        check_bash "$cmd"
        ;;
      Edit | Write | MultiEdit)
        file="$(printf '%s' "$input" | sed -n 's/.*"file_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
        check_edit "$file"
        ;;
    esac
    ;;
  *)
    printf 'usage: guard.sh edit <path> | bash <cmd> | commit | claude | kiro\n' >&2
    exit 2
    ;;
esac
