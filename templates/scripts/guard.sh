#!/usr/bin/env bash
# Block destructive commands, secret reads, test/migration edits, and files outside the plan.
# Usage: guard.sh edit <path> | bash <cmd> | commit | claude | kiro
# Claude Code and Kiro block PreToolUse only on exit 2 (stderr is the reason). Other codes do not block.
# https://code.claude.com/docs/en/hooks — https://kiro.dev/docs/hooks
set -u

block_code=1
block() {
  printf 'blocked: %s\n' "$1" >&2
  exit "$block_code"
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

regex_commit_scan() {
  local diff added
  diff="$(git diff --cached -U0 2>/dev/null || true)"
  added="$(printf '%s\n' "$diff" | grep -E '^\+' | grep -vE '^\+\+\+' || true)"
  if printf '%s\n' "$added" | grep -E -q 'AKIA[0-9A-Z]{16}|BEGIN (RSA |OPENSSH )?PRIVATE KEY'; then
    block "secret in commit"
  fi
}

check_commit() {
  if command -v gitleaks >/dev/null 2>&1; then
    if gitleaks git --help >/dev/null 2>&1; then
      # v8.19+: `protect --staged` is deprecated. `--staged` scans the index.
      gitleaks git --staged --no-banner || exit $?
      return 0
    fi
    if gitleaks protect --help >/dev/null 2>&1; then
      gitleaks protect --staged --no-banner || exit $?
      return 0
    fi
    printf 'gitleaks is installed but has neither git --staged nor protect --staged.\n' >&2
    exit 1
  fi
  if [[ "${SDK_SKIP_GITLEAKS:-}" == 1 ]]; then
    printf 'SDK_SKIP_GITLEAKS=1: gitleaks is missing, running the regex fallback.\n' >&2
    regex_commit_scan
    return 0
  fi
  printf 'gitleaks is missing. Install https://github.com/gitleaks/gitleaks and commit again.\n' >&2
  printf 'Skip only on purpose: SDK_SKIP_GITLEAKS=1.\n' >&2
  exit 1
}

parse_hook() {
  local input="$1"
  if command -v jq >/dev/null 2>&1; then
    tool="$(printf '%s' "$input" | jq -r '.tool_name // empty')"
    cmd="$(printf '%s' "$input" | jq -r '.tool_input.command // empty')"
    file="$(printf '%s' "$input" | jq -r '.tool_input.file_path // .tool_input.path // .tool_input.filePath // empty')"
    return 0
  fi
  local parsed
  parsed="$(printf '%s' "$input" | node -e '
    let raw = "";
    process.stdin.on("data", (chunk) => { raw += chunk; });
    process.stdin.on("end", () => {
      const data = JSON.parse(raw);
      const input = data.tool_input || {};
      const file = input.file_path || input.path || input.filePath || "";
      const enc = (value) => encodeURIComponent(String(value ?? ""));
      process.stdout.write([enc(data.tool_name || ""), enc(input.command || ""), enc(file)].join("\n"));
    });
  ')" || {
    printf 'could not parse hook JSON\n' >&2
    exit "$block_code"
  }
  tool="$(printf '%s' "$parsed" | sed -n '1p' | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s.trim())))')"
  cmd="$(printf '%s' "$parsed" | sed -n '2p' | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s.trim())))')"
  file="$(printf '%s' "$parsed" | sed -n '3p' | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s.trim())))')"
}

mode="${1:-}"
case "$mode" in
  edit) check_edit "${2:-}" ;;
  bash) check_bash "${2:-}" ;;
  commit) check_commit ;;
  claude | kiro)
    block_code=2
    input="$(cat || true)"
    tool=""
    cmd=""
    file=""
    parse_hook "$input"
    case "$tool" in
      Bash | bash | shell | execute_bash) check_bash "$cmd" ;;
      Edit | Write | MultiEdit | fs_write | write) check_edit "$file" ;;
    esac
    ;;
  *)
    printf 'usage: guard.sh edit <path> | bash <cmd> | commit | claude | kiro\n' >&2
    exit 2
    ;;
esac
