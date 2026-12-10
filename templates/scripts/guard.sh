#!/usr/bin/env bash
# Block destructive commands, secret reads, test/migration edits, and files outside the plan.
# Usage: guard.sh edit <path> | bash <cmd> | commit | ci | claude | kiro | codex | cursor
# Claude Code, Kiro, and Codex block PreToolUse on exit 2 (stderr is the reason).
# Cursor treats exit 2 as deny.
set -u

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
block_code=1
mode=""
files=""
edit_text=""
tool=""
cmd=""
block() {
  printf 'blocked: %s\n' "$1" >&2
  if [[ -f "${script_dir}/notify.sh" ]]; then
    bash "${script_dir}/notify.sh" "guard-block: ${1//$'\n'/ }" || true
  fi
  exit "$block_code"
}

# Adoption levels (specs-driven/config.yaml `levels: [1, 2, 3]`). Missing or invalid: all eight on.
kit_levels=""
level_on() {
  if [[ -z "$kit_levels" ]]; then
    kit_levels="$(sed -n 's/^levels:[[:space:]]*//p' "$(repo_root)/specs-driven/config.yaml" 2>/dev/null | head -n 1 | sed 's/[^0-9,]//g')"
    [[ "$kit_levels" =~ ^[1-8](,[1-8])*$ ]] || kit_levels=1,2,3,4,5,6,7,8
  fi
  [[ ",$kit_levels," == *",$1,"* ]]
}

# L5 (TDD): existing tests are frozen and the tests phase waits for tests-approved.
tdd_on() {
  level_on 5
}

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

repo_root() {
  git rev-parse --show-toplevel 2>/dev/null || pwd
}

collapse_abs() {
  local input="$1" part
  local -a parts=() out=()
  IFS=/ read -ra parts <<< "$input"
  for part in "${parts[@]}"; do
    [[ -z "$part" || "$part" == "." ]] && continue
    if [[ "$part" == ".." ]]; then
      [[ ${#out[@]} -eq 0 ]] && return 1
      out=("${out[@]:0:${#out[@]}-1}")
      continue
    fi
    out+=("$part")
  done
  local joined="" piece
  for piece in "${out[@]}"; do
    joined+="/${piece}"
  done
  printf '%s' "${joined:-/}"
}

follow_links() {
  local path="$1" root="$2" depth="${3:-0}" name target rest
  local -a parts=()
  local i j current
  [[ "$depth" -lt 12 ]] || return 1
  [[ "$path" == "$root" || "$path" == "$root"/* ]] || return 1
  [[ "$path" == "$root" ]] && { printf '%s' "$root"; return 0; }
  IFS=/ read -ra parts <<< "${path#"$root"/}"
  current="$root"
  for i in "${!parts[@]}"; do
    name="${parts[$i]}"
    [[ -n "$name" ]] || continue
    if [[ -L "$current/$name" ]]; then
      target="$(readlink "$current/$name")"
      [[ "$target" == /* ]] || target="$current/$target"
      target="$(collapse_abs "$target")" || return 1
      rest=""
      for ((j = i + 1; j < ${#parts[@]}; j++)); do
        rest+="/${parts[$j]}"
      done
      if [[ -n "$rest" ]]; then
        target="$(collapse_abs "${target}${rest}")" || return 1
      fi
      follow_links "$target" "$root" $((depth + 1))
      return $?
    fi
    current="$current/$name"
  done
  printf '%s' "$current"
}

normalize_repo_path() {
  local raw root abs collapsed resolved
  raw="$(trim "$1")"
  [[ -n "$raw" ]] || return 0
  root="$(repo_root)"
  if [[ "$raw" == /* ]]; then
    abs="$raw"
  else
    abs="$root/$raw"
  fi
  collapsed="$(collapse_abs "$abs")" || return 1
  resolved="$(follow_links "$collapsed" "$root" 0)" || return 1
  [[ "$resolved" == "$root" || "$resolved" == "$root"/* ]] || return 1
  if [[ "$resolved" == "$root" ]]; then
    printf ''
    return 0
  fi
  printf '%s' "${resolved#"$root"/}"
}

relativize() {
  local path status
  path="$(normalize_repo_path "$1")"
  status=$?
  if [[ "$status" -ne 0 ]]; then
    block "escapes repo $1"
  fi
  printf '%s' "$path"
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
    migrations/* | */migrations/* | migrate/* | */migrate/*) return 0 ;;
    *) return 1 ;;
  esac
}

is_secret_path() {
  case "$1" in
    .env.example | */.env.example | *.env.example) return 1 ;;
    .env | .env.* | */.env | */.env.* | secrets/* | */secrets/*) return 0 ;;
    *) return 1 ;;
  esac
}

is_agent_mode() {
  case "$mode" in
    claude | kiro | codex | cursor) return 0 ;;
    *) return 1 ;;
  esac
}

is_protected_config() {
  case "$1" in
    scripts/* | .claude/settings.json | .claude/settings.local.json | .kiro/hooks/* | .codex/hooks.json | .cursor/hooks.json | lefthook.yml | .githooks/* | specs-driven/config.yaml | .github/CODEOWNERS | CODEOWNERS | .github/workflows/*)
      return 0
      ;;
    *) return 1 ;;
  esac
}

split_commas() {
  local raw="$1" item
  [[ -n "$raw" ]] || return 0
  while [[ "$raw" == *","* ]]; do
    item="${raw%%,*}"
    printf '%s\n' "$item"
    raw="${raw#*,}"
  done
  printf '%s\n' "$raw"
}

has_label() {
  local want="$1" raw="${PR_LABELS:-}" label
  while read -r label; do
    [[ "$(trim "$label")" == "$want" ]] && return 0
  done < <(split_commas "$raw")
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
  while read -r pair; do
    [[ -n "$pair" ]] || continue
    name="$(trim "${pair%%=*}")"
    login="$(trim "${pair#*=}")"
    if [[ "$name" == "$want" ]]; then
      printf '%s' "$login"
      return 0
    fi
  done < <(split_commas "${LABEL_ACTORS:-}")
  return 1
}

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
  if is_agent_mode; then
    return 1
  fi
  return 0
}

path_listed() {
  local path="$1" file="$2" esc
  # shellcheck disable=SC2016
  esc="$(printf '%s' "$path" | sed -e 's/[.[\*^$()+?{|\\]/\\&/g')"
  grep -E -q "(^|[^A-Za-z0-9_./-])${esc}([^A-Za-z0-9_./-]|$)" "$file"
}

extract_patterns() {
  local file="$1" line
  [[ -f "$file" ]] || return 0
  while IFS= read -r line; do
    while [[ "$line" =~ \`([^\`]+)\` ]]; do
      printf '%s\n' "${BASH_REMATCH[1]}"
      line="${line#*\`}"
      line="${line#*\`}"
    done
  done < "$file"
}

glob_match() {
  local pat="$1" path="$2" regex
  # shellcheck disable=SC2016
  regex="$(printf '%s' "$pat" | sed -e 's/[.[^$()+{|\\]/\\&/g' -e 's/\*\*/@@G@@/g' -e 's/\*/[^\/]*/g' -e 's/@@G@@/.*/g' -e 's/?/[^\/]/g')"
  # shellcheck disable=SC3010
  [[ "$path" =~ ^${regex}$ ]]
}

pattern_match() {
  local pat="$1" path="$2" last
  pat="$(trim "$pat")"
  [[ -n "$pat" ]] || return 1
  if [[ "$pat" == *'*'* || "$pat" == *'?'* ]]; then
    glob_match "$pat" "$path"
    return
  fi
  if [[ "$pat" == */ ]]; then
    [[ "$path" == "$pat"* ]]
    return
  fi
  if [[ "$path" == "$pat" ]]; then
    return 0
  fi
  last="${pat##*/}"
  if [[ "$last" != *.* && "$path" == "$pat"/* ]]; then
    return 0
  fi
  return 1
}

path_allowed() {
  local path="$1" pat
  if path_listed "$path" "$design"; then
    return 0
  fi
  while IFS= read -r pat; do
    if pattern_match "$pat" "$path"; then
      return 0
    fi
  done < <(extract_patterns "$design")
  return 1
}

list_owners() {
  if [[ -f specs-driven/config.yaml ]]; then
    awk '
      /^owner:/ { gsub(/["'\'']/, "", $2); print tolower($2) }
      /^owners:/ { o=1; next }
      o && /^  - / { v=$0; sub(/^  - /, "", v); gsub(/["'\'']/, "", v); print tolower(v); next }
      o && /^[^ ]/ { o=0 }
    ' specs-driven/config.yaml
  fi
  if [[ -f .github/CODEOWNERS ]]; then
    grep -oE '@[A-Za-z0-9][A-Za-z0-9-]*' .github/CODEOWNERS | tr -d '@' | tr '[:upper:]' '[:lower:]'
  fi
}

is_owner_login() {
  local name="$1" owner
  name="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"
  name="${name#@}"
  human_login "$name" || return 1
  while IFS= read -r owner; do
    owner="$(trim "$owner")"
    [[ -n "$owner" && "$owner" != *'<'* ]] || continue
    [[ "$owner" == "$name" ]] && return 0
  done < <(list_owners)
  return 1
}

change_approved() {
  local proposal name actor
  proposal="${design%/design.md}/proposal.md"
  if [[ -f "$proposal" ]]; then
    name="$(sed -n 's/^Approved-by:[[:space:]]*//p' "$proposal" | head -n 1)"
    name="$(trim "$name")"
    if is_owner_login "$name"; then
      return 0
    fi
  fi
  load_pr_labels
  if has_label plan-approved; then
    actor="$(label_actor plan-approved || true)"
    if is_owner_login "$actor"; then
      return 0
    fi
  fi
  return 1
}

# A bug fix opened by `sdk fix` (Kind: fix) edits code without plan-approved; the PR review approves it.
# Only a tier-0, low-risk fix with no spec delta and no tasks qualifies. Any other change still waits for an owner.
fix_field() {
  sed -n "s/^$1:[[:space:]]*//p" "$2" | head -n 1 | tr -d '[:space:]'
}

change_is_fast_fix() {
  local folder proposal
  [[ -n "$design" && -f "$design" ]] || return 1
  folder="${design%/design.md}"
  proposal="$folder/proposal.md"
  [[ -f "$proposal" ]] || return 1
  [[ "$(fix_field Kind "$proposal")" == fix ]] || return 1
  [[ "$(fix_field Tier "$proposal")" == tier-0 ]] || return 1
  [[ "$(fix_field Risk "$proposal")" == low ]] || return 1
  [[ -e "$folder/tasks.md" ]] && return 1
  if [[ -d "$folder/specs" ]] && [[ -n "$(find "$folder/specs" -type f 2>/dev/null | head -n 1)" ]]; then
    return 1
  fi
  return 0
}

# CI, lint and type config, agent and kit files, and current specs: a fix that edits them waits for plan-approved.
fix_needs_plan() {
  is_protected_config "$1" && return 0
  case "$1" in
    .github/* | .gitattributes | .gitleaks.toml | .gitleaksignore | .semgrep* | .devcontainer/* | .mcp.json) return 0 ;;
    AGENTS.md | CLAUDE.md | GEMINI.md | REVIEW.md | GOVERNANCE.md | .claude/* | .cursor/* | .kiro/* | .codex/* | .agents/* | skills/*) return 0 ;;
    specs-driven/specs/* | specs-driven/*.md | specs-driven/*.yaml) return 0 ;;
    eslint.config.* | */eslint.config.* | .eslintrc* | */.eslintrc* | tsconfig*.json | */tsconfig*.json) return 0 ;;
    .prettierrc* | */.prettierrc* | prettier.config.* | biome.json | biome.jsonc | */biome.json | */biome.jsonc) return 0 ;;
    ruff.toml | */ruff.toml | .golangci* | .stylelintrc* | .rubocop.yml | phpstan*.neon* | .dependency-cruiser* | stryker.conf* | .importlinter) return 0 ;;
    *) return 1 ;;
  esac
}

FIX_MAX_FILES=10

# A fix lists each file it touches under ## Files in design.md; the guard adds a missing one instead of blocking.
fix_add_file() {
  local path="$1" count tmp
  [[ "$mode" == ci ]] && return 0
  count="$(awk '/^## /{ f = ($0 == "## Files") ; next } f && /`[^`]+`/ { n++ } END { print n + 0 }' "$design")"
  if [[ "$count" -ge "$FIX_MAX_FILES" ]]; then
    block "fix touches more than ${FIX_MAX_FILES} files $path. Fix: split it, or open a normal change with /sdk:new for an owner to approve"
  fi
  tmp="${design}.tmp.$$"
  if ! FIX_LINE="- \`${path}\`: touched by the fix" awk '
    { l[NR] = $0 }
    END {
      line = ENVIRON["FIX_LINE"]
      start = 0
      stop = NR + 1
      for (i = 1; i <= NR; i++) if (l[i] == "## Files") { start = i; break }
      if (!start) {
        for (i = 1; i <= NR; i++) print l[i]
        print ""; print "## Files"; print ""; print line
        exit
      }
      for (i = start + 1; i <= NR; i++) if (l[i] ~ /^## /) { stop = i; break }
      last = start
      for (i = start + 1; i < stop; i++) if (l[i] !~ /^[[:space:]]*$/ && l[i] !~ /^- Add each file you change here/) last = i
      for (i = 1; i <= NR; i++) {
        if (i > start && i < stop && l[i] ~ /^- Add each file you change here/) continue
        print l[i]
        if (i == last) {
          if (last == start) print ""
          print line
        }
      }
    }
  ' "$design" > "$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  mv "$tmp" "$design" || return 1
  printf 'notice: added %s to %s\n' "$path" "$design" >&2
  return 0
}

phase_is_ask() {
  [[ "${SDK_PHASE:-}" == ask ]] && return 0
  [[ -f .sdk/phase ]] || return 1
  [[ "$(tr -d '[:space:]' < .sdk/phase)" == ask ]]
}

phase_is_tests() {
  tdd_on || return 1
  [[ "${SDK_PHASE:-}" == tests ]] && return 0
  [[ -f .sdk/phase ]] || return 1
  [[ "$(tr -d '[:space:]' < .sdk/phase)" == tests ]]
}

tests_approved_now() {
  load_pr_labels
  has_label tests-approved || return 1
  local actor
  actor="$(label_actor tests-approved || true)"
  human_login "$actor"
}

read_only_edit() {
  phase_is_ask || return 0
  case "$1" in
    specs-driven/changes/_scratch | specs-driven/changes/_scratch/*) return 0 ;;
  esac
  block "read-only $1"
}

load_pr_labels() {
  [[ -n "${PR_LABELS:-}" ]] && return 0
  [[ "${SDK_SKIP_GH:-}" == 1 ]] && return 0
  local cache=".sdk/label-cache" now mtime age json number labels repo events
  mkdir -p .sdk 2>/dev/null || true
  if [[ -f "$cache" ]]; then
    now="$(date +%s)"
    mtime="$(stat -c %Y "$cache" 2>/dev/null || echo 0)"
    age="$((now - mtime))"
    if [[ "$age" -lt 30 ]]; then
      # shellcheck disable=SC1090
      . "$cache"
      return 0
    fi
  fi
  if ! command -v gh >/dev/null 2>&1; then
    GH_APPROVAL_NOTE="gh is not installed. Fix: install the GitHub CLI and run gh auth login"
    return 0
  fi
  if ! json="$(gh pr view --json number,labels 2>/dev/null)"; then
    GH_APPROVAL_NOTE="No pull request for this branch. Fix: /sdk:new"
    return 0
  fi
  number="$(printf '%s' "$json" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const j=JSON.parse(s); process.stdout.write(String(j.number||""));})')"
  labels="$(printf '%s' "$json" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const j=JSON.parse(s); process.stdout.write((j.labels||[]).map(l=>l.name).join(","));})')"
  PR_LABELS="$labels"
  LABEL_ACTORS=""
  repo="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)"
  if [[ -n "$repo" && -n "$number" ]]; then
    events="$(gh api "repos/${repo}/issues/${number}/events" --jq '.[] | select(.event=="labeled") | "\(.label.name)=\(.actor.login)"' 2>/dev/null || true)"
    LABEL_ACTORS="$(printf '%s\n' "$events" | awk -F= 'NF>=2 {a[$1]=$2} END {for (k in a) printf "%s=%s,", k, a[k]}')"
  fi
  export PR_LABELS LABEL_ACTORS
  printf 'PR_LABELS=%q\nLABEL_ACTORS=%q\n' "$PR_LABELS" "$LABEL_ACTORS" > "$cache"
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
  local path
  path="$(relativize "$1")"
  [[ -n "$path" ]] || return 0
  if is_agent_mode && is_protected_config "$path"; then
    block "protected config $path"
  fi
  if is_agent_mode && [[ "$edit_text" == *"Approved-by:"* ]]; then
    block "Approved-by change"
  fi
  if is_agent_mode && [[ "$path" == */proposal.md && "$edit_text" =~ Kind:[[:space:]]*fix ]]; then
    block "Kind: fix change. Only sdk fix sets it"
  fi
  if is_secret_path "$path"; then
    block "secret read $path"
  fi
  if tdd_on && is_test_path "$path" && [[ -e "$path" ]] && ! allow_existing_tests; then
    block "test edit $path"
  fi
  if is_migration_path "$path" && ! allow_migrations; then
    block "migration edit $path"
  fi
  if phase_is_tests && ! tests_approved_now; then
    case "$path" in
      specs-driven/changes/*) ;;
      *)
        if ! is_test_path "$path"; then
          block "tests-approved required $path. Fix: an owner adds the tests-approved label"
        fi
        ;;
    esac
  fi
  case "$path" in
    specs-driven/changes/*)
      read_only_edit "$path"
      return 0
      ;;
    scripts/*)
      read_only_edit "$path"
      return 0
      ;;
  esac
  if is_test_path "$path" && [[ ! -e "$path" ]]; then
    read_only_edit "$path"
    return 0
  fi
  read_only_edit "$path"
  resolve_design
  local fast=0
  change_is_fast_fix && fast=1
  if [[ "$fast" -eq 1 ]] && ! fix_needs_plan "$path"; then
    :
  elif ! change_approved; then
    if [[ "$fast" -eq 1 ]]; then
      block "not approved $path. A fix that edits CI, lint, or kit files needs plan-approved. Fix: an owner adds the plan-approved label"
    fi
    block "not approved $path. ${GH_APPROVAL_NOTE:-Fix: an owner adds the plan-approved label}"
  fi
  if [[ -n "$design" && -f "$design" ]]; then
    if ! path_allowed "$path"; then
      if [[ "$fast" -eq 1 ]] && fix_add_file "$path"; then
        return 0
      fi
      block "outside plan $path"
    fi
  fi
}

check_read() {
  local path
  path="$(relativize "$1")"
  if is_secret_path "$path"; then
    block "secret read $path"
  fi
}

db_host() {
  local url="$1" rest host
  [[ "$url" == *"://"* ]] || return 0
  rest="${url#*://}"
  if [[ "$rest" == *@* ]]; then
    rest="${rest##*@}"
  fi
  host="${rest%%/*}"
  host="${host%%\?*}"
  host="${host%%:*}"
  host="${host#[}"
  host="${host%]}"
  printf '%s' "$host"
}

is_migrate_cmd() {
  local command="$1"
  if [[ "$command" =~ (^|[[:space:];|&])git[[:space:]]+commit ]]; then
    return 1
  fi
  if [[ "$command" =~ (^|[[:space:];|&])(migrate|alembic|flyway|sqitch|goose|diesel)([[:space:]]|$) ]]; then
    return 0
  fi
  if [[ "$command" =~ prisma[[:space:]]+migrate ]]; then
    return 0
  fi
  if [[ "$command" =~ (^|[[:space:];|&])(npm|pnpm|yarn|bun|npx)[[:space:]]+([^[:space:]]+[[:space:]]+)*[^[:space:]]*migrate([^[:space:]]|$) ]]; then
    return 0
  fi
  return 1
}

block_existing_test_args() {
  local command="$1" token raw
  raw="${command//\'/ }"
  raw="${raw//\"/ }"
  raw="${raw//\(/ }"
  raw="${raw//\)/ }"
  raw="${raw//,/ }"
  set -f
  for token in $raw; do
    [[ "$token" == /* || "$token" == */* || "$token" == *.* ]] || continue
    token="$(relativize "$token")"
    if is_test_path "$token" && [[ -e "$token" ]]; then
      block "test edit $token"
    fi
  done
  set +f
}

each_file() {
  local kind="$1" path
  while IFS= read -r path; do
    [[ -z "$path" ]] && continue
    if [[ "$kind" == edit ]]; then
      check_edit "$path"
    else
      check_read "$path"
    fi
  done <<< "$files"
}

check_bash() {
  local command="$1" token target
  if [[ "$command" =~ rm[[:space:]]+-[A-Za-z]*f[A-Za-z]*[[:space:]]+(/($|[[:space:]])|~|\$HOME) ]] || [[ "$command" =~ mkfs ]] || [[ "$command" =~ dd[[:space:]]+if= ]]; then
    block "destructive command"
  fi
  if [[ "$command" =~ \|(bash|sh)[[:space:]]*$ ]] || [[ "$command" =~ curl[^|]*\|[[:space:]]*(ba)?sh ]]; then
    block "pipe to shell"
  fi
  if [[ "$command" =~ --no-verify ]] || [[ "$command" =~ (^|[[:space:]])(LEFTHOOK|HUSKY)=0([[:space:]]|$) ]] || [[ "$command" =~ core\.hooksPath ]]; then
    block "hook bypass"
  fi
  if [[ "$command" =~ (^|[[:space:];|&])git[[:space:]]+commit([[:space:]]|$) ]]; then
    set -f
    for token in $command; do
      if [[ "$token" == -* && "$token" != --* && "$token" == *n* ]]; then
        block "hook bypass"
      fi
    done
    set +f
  fi
  if [[ "$command" =~ (^|[[:space:];|&])git[[:space:]]+push([[:space:]]|$) ]]; then
    if [[ "$command" =~ (^|[[:space:]])(--force|--force-with-lease)([[:space:]]|$) ]]; then
      block "force push"
    fi
    set -f
    for token in $command; do
      if [[ "$token" == -* && "$token" != --* && "$token" == *f* ]]; then
        block "force push"
      fi
      if [[ "$token" == +* ]]; then
        block "force push"
      fi
    done
    set +f
  fi
  if [[ "$command" =~ (^|[;&|[:space:]])(printenv)([[:space:]]|$) ]] || [[ "$command" =~ (^|[;&|])[[:space:]]*env[[:space:]]*$ ]] || [[ "$command" =~ (^|[;&|])[[:space:]]*env[[:space:]]*\| ]]; then
    block "secret read"
  fi
  if [[ "$command" =~ (^|[[:space:];|&])(echo|printf)[[:space:]].*\$\{?[A-Za-z0-9_]*(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|DATABASE_URL) ]]; then
    block "secret read"
  fi
  if [[ "$command" =~ (^|[[:space:]<\"\'\`=])([^[:space:]\"\'\`<>]*\.env(\.[A-Za-z0-9_-]+)?) ]]; then
    token="${BASH_REMATCH[2]}"
    if is_secret_path "$token" || is_secret_path "$(basename "$token")"; then
      block "secret read"
    fi
  fi
  if is_agent_mode && [[ "$command" == *"Approved-by:"* ]]; then
    block "Approved-by change"
  fi
  if is_agent_mode && [[ "$command" =~ Kind:[[:space:]]*fix ]]; then
    block "Kind: fix change. Only sdk fix sets it"
  fi
  if [[ "$command" =~ (^|[[:space:];|&])(sed|tee|cp|rm|truncate|touch|mv|dd|python|python3|node|ruby|perl)([[:space:]]|$) ]] || [[ "$command" =~ (^|[[:space:];|&])git[[:space:]]+rm([[:space:]]|$) ]]; then
    if tdd_on; then
      block_existing_test_args "$command"
    fi
  fi
  if [[ "$command" =~ (^|[^0-9A-Za-z])(\>{1,2})[[:space:]]*([^[:space:];|&]+) ]]; then
    target="${BASH_REMATCH[3]}"
    target="${target//\'/}"
    target="${target//\"/}"
    if [[ "$target" != /dev/null && "$target" != /dev/stderr && "$target" != /dev/stdout ]]; then
      check_edit "$target"
    fi
  fi
  if is_migrate_cmd "$command"; then
    local url host
    url="${DATABASE_URL:-}"
    host="$(db_host "$url")"
    if [[ "$host" != localhost && "$host" != 127.0.0.1 ]]; then
      block "non-local migration"
    fi
  fi
  if bash_needs_allowlist && ! bash_is_readonly "$command"; then
    if phase_is_ask; then
      block "read-only command"
    fi
    block "not approved command. ${GH_APPROVAL_NOTE:-Fix: an owner adds the plan-approved label}"
  fi
  if phase_is_tests && ! tests_approved_now && ! bash_is_readonly "$command"; then
    block "tests-approved required. Fix: an owner adds the tests-approved label"
  fi
}

bash_segment_ok() {
  local segment
  segment="$(trim "$1")"
  [[ -z "$segment" ]] && return 0
  [[ "$segment" =~ ^(cat|ls|rg|grep|egrep|fgrep|echo|printf|pwd|head|tail|wc|true|false|git[[:space:]]+(status|diff|log|rev-parse|branch|show)|npm[[:space:]]+(test|run[[:space:]]+test)|pnpm[[:space:]]+(test|run[[:space:]]+test)|yarn[[:space:]]+test|pytest|go[[:space:]]+test|bash[[:space:]]+scripts/sdk([[:space:]].*)?)([[:space:]].*)?$ ]]
}

bash_is_readonly() {
  local raw="$1" segment
  raw="${raw//||/$'\n'}"
  raw="${raw//&&/$'\n'}"
  raw="${raw//;/$'\n'}"
  raw="${raw//|/$'\n'}"
  while IFS= read -r segment; do
    bash_segment_ok "$segment" || return 1
  done <<< "$raw"
}

has_open_change() {
  local dir
  for dir in specs-driven/changes/*; do
    [[ -d "$dir" && -f "$dir/design.md" ]] || continue
    [[ "$dir" == "specs-driven/changes/archive" ]] && continue
    return 0
  done
  return 1
}

bash_needs_allowlist() {
  phase_is_ask && return 0
  has_open_change || return 1
  local count
  count="$(find specs-driven/changes -mindepth 2 -name design.md ! -path '*/archive/*' 2>/dev/null | wc -l | tr -d ' ')"
  if [[ -z "${SPEC_CHANGE:-}" && "$count" != "1" ]]; then
    return 0
  fi
  resolve_design
  if change_is_fast_fix; then
    return 1
  fi
  if change_approved; then
    return 1
  fi
  return 0
}

check_patch() {
  local line path
  if is_agent_mode && [[ "$cmd" == *"Approved-by:"* ]]; then
    block "Approved-by change"
  fi
  if is_agent_mode && [[ "$cmd" == *proposal.md* && "$cmd" =~ Kind:[[:space:]]*fix ]]; then
    block "Kind: fix change. Only sdk fix sets it"
  fi
  while IFS= read -r line; do
    if [[ "$line" =~ ^\*\*\*\ (Update|Add|Delete)\ File:\ (.*)$ ]]; then
      path="$(trim "${BASH_REMATCH[2]}")"
      check_edit "$path"
    fi
  done <<< "$cmd"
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
    files="$(printf '%s' "$input" | jq -r '[.tool_input.file_path, .tool_input.path, .tool_input.filePath, .file_path, (.tool_input.operations[]?.path)] | map(select(type == "string" and . != "")) | unique | .[]')"
    edit_text="$(printf '%s' "$input" | jq -r '[.tool_input.content, .tool_input.new_string, .tool_input.old_string] | map(select(type == "string")) | join("\n")')"
    return 0
  fi
  local parsed
  parsed="$(printf '%s' "$input" | node -e '
    let raw = "";
    process.stdin.on("data", (chunk) => { raw += chunk; });
    process.stdin.on("end", () => {
      const data = JSON.parse(raw);
      const body = data.tool_input || {};
      const files = [];
      for (const value of [body.file_path, body.path, body.filePath, data.file_path]) {
        if (value) files.push(String(value));
      }
      for (const op of body.operations || []) {
        if (op && op.path) files.push(String(op.path));
      }
      const edit = [body.content, body.new_string, body.old_string].filter((value) => typeof value === "string").join("\n");
      const enc = (value) => encodeURIComponent(String(value ?? ""));
      process.stdout.write([enc(data.tool_name || ""), enc(body.command || data.command || ""), enc(files.join("\n")), enc(edit)].join("\n"));
    });
  ')" || {
    printf 'could not parse hook JSON\n' >&2
    exit "$block_code"
  }
  decode_line() {
    printf '%s' "$1" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.stdout.write(decodeURIComponent(s.replace(/\n$/,""))))'
  }
  tool="$(decode_line "$(printf '%s' "$parsed" | sed -n '1p')")"
  cmd="$(decode_line "$(printf '%s' "$parsed" | sed -n '2p')")"
  files="$(decode_line "$(printf '%s' "$parsed" | sed -n '3p')")"
  edit_text="$(decode_line "$(printf '%s' "$parsed" | sed -n '4p')")"
}

dispatch_tool() {
  case "$tool" in
    Bash | bash | shell | execute_bash | Shell) check_bash "$cmd" ;;
    Read | read | fs_read) each_file read ;;
    Edit | Write | MultiEdit | fs_write | write | Delete | delete) each_file edit ;;
    apply_patch) check_patch ;;
    "")
      if [[ -n "$cmd" ]]; then
        check_bash "$cmd"
      elif [[ -n "$files" ]]; then
        each_file read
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
    parse_hook "$input"
    dispatch_tool
    ;;
  *)
    printf 'usage: guard.sh edit <path> | bash <cmd> | commit | ci | claude | kiro | codex | cursor\n' >&2
    exit 2
    ;;
esac
