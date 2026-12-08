#!/usr/bin/env bash
# Block destructive commands, secret reads, test/migration edits, and files outside the plan.
# Usage: guard.sh edit <path> | bash <cmd> | commit | ci | claude | kiro | codex | cursor
# Claude Code, Kiro, and Codex block PreToolUse on exit 2 (stderr is the reason).
# Cursor treats exit 2 as deny. https://code.claude.com/docs/en/hooks
# https://kiro.dev/docs/hooks — https://learn.chatgpt.com/docs/hooks — https://cursor.com/docs/hooks
set -u

block_code=1
mode=""
block() {
  printf 'blocked: %s\n' "$1" >&2
  exit "$block_code"
}

is_test_path() {
  case "$1" in
    test/* | tests/* | __tests__/* | */test/* | */tests/* | */__tests__/*) return 0 ;;
    *.test.* | *.spec.* | *_test.* | *Test.* | test_*.py | */test_*.py) return 0 ;;
    *) return 1 ;;
  esac
}

is_migration_path() {
  case "$1" in
    *migrat*) return 0 ;;
    *) return 1 ;;
  esac
}

is_secret_path() {
  case "$1" in
    .env | .env.* | */.env | */.env.* | secrets/* | */secrets/*) return 0 ;;
    *) return 1 ;;
  esac
}

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

has_label() {
  local want="$1" raw="${PR_LABELS:-}" label
  local IFS=','
  for label in $raw; do
    [[ "$(trim "$label")" == "$want" ]] && return 0
  done
  return 1
}

human_login() {
  local login="$1"
  [[ -n "$login" ]] || return 1
  [[ "$login" == *'[bot]' ]] && return 1
  [[ "$(printf '%s' "$login" | tr '[:upper:]' '[:lower:]')" == agent ]] && return 1
  [[ "$(printf '%s' "$login" | tr '[:upper:]' '[:lower:]')" == dependabot ]] && return 1
  return 0
}

label_actor() {
  local want="$1" pair name login
  local IFS=','
  for pair in ${LABEL_ACTORS:-}; do
    name="$(trim "${pair%%=*}")"
    login="$(trim "${pair#*=}")"
    if [[ "$name" == "$want" ]]; then
      printf '%s' "$login"
      return 0
    fi
  done
  return 1
}

# SDK_ALLOW_TESTS is ignored in the agent shell. CI honors it only with a
# human-added tests-approved label. The pre-commit hook unsets the variable.
allow_existing_tests() {
  [[ "${SDK_ALLOW_TESTS:-}" == 1 ]] || return 1
  [[ "$mode" == ci ]] || return 1
  has_label tests-approved || return 1
  local actor
  actor="$(label_actor tests-approved || true)"
  human_login "$actor"
}

allow_migrations() {
  [[ "${SDK_ALLOW_MIGRATIONS:-}" == 1 ]] || return 1
  case "$mode" in
    claude | kiro | codex | cursor) return 1 ;;
    *) return 0 ;;
  esac
}

path_listed() {
  local path="$1" file="$2" esc
  # The sed program is literal. Single quotes are required so the shell does not expand it.
  # shellcheck disable=SC2016
  esc="$(printf '%s' "$path" | sed -e 's/[.[\*^$()+?{|\\]/\\&/g')"
  grep -E -q "(^|[^A-Za-z0-9_./-])${esc}([^A-Za-z0-9_./-]|$)" "$file"
}

design=""
resolve_design() {
  design=""
  local change="${SPEC_CHANGE:-}"
  if [[ -n "$change" ]]; then
    case "$change" in
      *..* | /* | *$'\n'*) block "bad SPEC_CHANGE" ;;
    esac
    if [[ ! -f "specs-driven/changes/${change}/design.md" ]]; then
      block "no active change ${change}"
    fi
    design="specs-driven/changes/${change}/design.md"
    return 0
  fi
  local branch="" base=""
  branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  branch="${branch#refs/heads/}"
  if [[ -n "$branch" && "$branch" != "HEAD" ]]; then
    base="${branch##*/}"
    if [[ -f "specs-driven/changes/${branch}/design.md" ]]; then
      design="specs-driven/changes/${branch}/design.md"
      return 0
    fi
    if [[ "$base" != "$branch" && -f "specs-driven/changes/${base}/design.md" ]]; then
      design="specs-driven/changes/${base}/design.md"
      return 0
    fi
  fi
  local found=() dir
  for dir in specs-driven/changes/*; do
    [[ "$dir" == "specs-driven/changes/archive" ]] && continue
    [[ -f "$dir/design.md" ]] && found+=("$dir/design.md")
  done
  if [[ "${#found[@]}" -eq 1 ]]; then
    design="${found[0]}"
    return 0
  fi
  if [[ "${#found[@]}" -eq 0 ]]; then
    block "no active change"
  fi
  block "multiple open changes; set SPEC_CHANGE or name the branch after the change"
}

check_edit() {
  local path="$1"
  if is_secret_path "$path"; then
    block "secret read $path"
  fi
  if is_test_path "$path" && [[ -e "$path" ]] && ! allow_existing_tests; then
    block "test edit $path"
  fi
  if is_migration_path "$path" && ! allow_migrations; then
    block "migration edit $path"
  fi
  case "$path" in
    specs-driven/* | scripts/*) return 0 ;;
  esac
  resolve_design
  if [[ -n "$design" && -f "$design" ]]; then
    if ! path_listed "$path" "$design"; then
      block "outside plan $path"
    fi
  fi
}

check_read() {
  local path="$1"
  if is_secret_path "$path"; then
    block "secret read $path"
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
  if [[ "$cmd" =~ (^|[;&|[:space:]])(printenv)([[:space:]]|$) ]] || [[ "$cmd" =~ (^|[;&|])[[:space:]]*env[[:space:]]*$ ]] || [[ "$cmd" =~ (^|[;&|])[[:space:]]*env[[:space:]]*\| ]]; then
    block "secret read"
  fi
  if [[ "$cmd" =~ (^|[[:space:];|&])(cat|less|head|tail|more|bat|sed|awk|grep|source|\.)[[:space:]]+[^[:space:]]*\.env([^A-Za-z0-9_]|$) ]]; then
    block "secret read"
  fi
  if [[ "$cmd" =~ migrat ]]; then
    local url="${DATABASE_URL:-}"
    if [[ -z "$url" || ! "$url" =~ (localhost|127\.0\.0\.1) ]]; then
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
    cmd="$(printf '%s' "$input" | jq -r '.tool_input.command // .command // empty')"
    file="$(printf '%s' "$input" | jq -r '.tool_input.file_path // .tool_input.path // .tool_input.filePath // .file_path // empty')"
    return 0
  fi
  local parsed
  parsed="$(printf '%s' "$input" | node -e '
    let raw = "";
    process.stdin.on("data", (chunk) => { raw += chunk; });
    process.stdin.on("end", () => {
      const data = JSON.parse(raw);
      const input = data.tool_input || {};
      const file = input.file_path || input.path || input.filePath || data.file_path || "";
      const enc = (value) => encodeURIComponent(String(value ?? ""));
      process.stdout.write([enc(data.tool_name || ""), enc(input.command || data.command || ""), enc(file)].join("\n"));
    });
  ')" || {
    printf 'could not parse hook JSON\n' >&2
    exit "$block_code"
  }
  tool="$(printf '%s' "$parsed" | sed -n '1p' | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s.trim())))')"
  cmd="$(printf '%s' "$parsed" | sed -n '2p' | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s.trim())))')"
  file="$(printf '%s' "$parsed" | sed -n '3p' | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s.trim())))')"
}

dispatch_tool() {
  case "$tool" in
    Bash | bash | shell | execute_bash) check_bash "$cmd" ;;
    Read | read) check_read "$file" ;;
    Edit | Write | MultiEdit | fs_write | write) check_edit "$file" ;;
    apply_patch)
      check_bash "$cmd"
      if [[ -n "$file" ]]; then
        check_edit "$file"
      fi
      ;;
    "")
      if [[ -n "$cmd" ]]; then
        check_bash "$cmd"
      elif [[ -n "$file" ]]; then
        check_read "$file"
      fi
      ;;
  esac
}

mode="${1:-}"
case "$mode" in
  edit) check_edit "${2:-}" ;;
  bash) check_bash "${2:-}" ;;
  commit) check_commit ;;
  ci) check_edit "${2:-}" ;;
  claude | kiro | codex | cursor)
    block_code=2
    input="$(cat || true)"
    tool=""
    cmd=""
    file=""
    parse_hook "$input"
    dispatch_tool
    ;;
  *)
    printf 'usage: guard.sh edit <path> | bash <cmd> | commit | ci | claude | kiro | codex | cursor\n' >&2
    exit 2
    ;;
esac
