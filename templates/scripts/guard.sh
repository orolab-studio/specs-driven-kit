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

# Level-Up levels (specs-driven/config.yaml `levels: [1, 2, 3]`, schema level-up-2).
# Missing, invalid, or an older schema (not migrated yet): all eight on.
kit_levels=""
level_on() {
  if [[ -z "$kit_levels" ]]; then
    local cfg
    cfg="$(repo_root)/specs-driven/config.yaml"
    if grep -q '^schema:[[:space:]]*level-up-2' "$cfg" 2>/dev/null; then
      kit_levels="$(sed -n 's/^levels:[[:space:]]*//p' "$cfg" 2>/dev/null | head -n 1 | sed 's/[^0-9,]//g')"
    fi
    [[ "$kit_levels" =~ ^[1-8](,[1-8])*$ ]] || kit_levels=1,2,3,4,5,6,7,8
  fi
  [[ ",$kit_levels," == *",$1,"* ]]
}

# L3 Plan-First: code waits for an approved plan and stays inside it.
plan_on() {
  level_on 3
}

# L5 Enforcement: hook bypass, force push, and non-local migrations.
enforce_on() {
  level_on 5
}

# L6 Spec-Driven + TDD: existing tests are frozen; code waits for tests-approved.
tdd_on() {
  level_on 6
}

# [estimate] limits from specs-driven/config.yaml `limits:`.
limit_of() {
  local value
  value="$(awk -v k="$1" '/^limits:/ { f = 1; next } f && /^[^ ]/ { f = 0 } f { line = $0; sub(/#.*/, "", line); if (line ~ "^  " k ":") { sub("^  " k ":[[:space:]]*", "", line); gsub(/[^0-9]/, "", line); print line; exit } }' "$(repo_root)/specs-driven/config.yaml" 2>/dev/null)"
  [[ "$value" =~ ^[1-9][0-9]*$ ]] && printf '%s' "$value" || printf '%s' "$2"
}

# Only SDK task worktrees count; Claude Code's worktrees are managed separately.
# The first entry is the main checkout even when the hook runs in a linked worktree.
worktree_count() {
  local row root="" n=0
  while IFS= read -r -d '' row; do
    case "$row" in
      'worktree '*)
        if [[ -z "$root" ]]; then
          root="${row#worktree }"
        elif [[ "${row#worktree }" == "$root/.worktrees/"* ]]; then
          n=$((n + 1))
        fi
        ;;
    esac
  done < <(git worktree list --porcelain -z 2>/dev/null)
  printf '%s' "$n"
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
    abs="${work_dir:-$root}/$raw"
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
  local path
  path="$(normalize_repo_path "$1")" || return 1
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
    scripts/* | .claude/settings.json | .claude/settings.local.json | .claude/agents/* | .kiro/hooks/* | .codex/hooks.json | .cursor/hooks.json | lefthook.yml | lefthook-local.yml | .githooks/* | .gitleaks.toml | specs-driven/config.yaml | specs-driven/manifest.json | specs-driven/pending-decisions.json | .git | .git/* | .github/CODEOWNERS | CODEOWNERS | .github/workflows/* | .github/actions/* | .sdk | .sdk/*)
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

# Only an owner's plan-approved label counts. Approved-by: in proposal.md is a record for
# `sdk apply`/`archive`, never proof for the guard (an agent could write it).
change_approved() {
  local actor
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

# Init is workflow state, not proof of an owner approval. It never grants writes
# to executable config or source, and is not inherited from the environment.
phase_is_init() {
  [[ -d .sdk && ! -L .sdk && -f .sdk/phase && ! -L .sdk/phase ]] || return 1
  [[ "$(< .sdk/phase)" == init ]]
}

init_doc_write() {
  local path="$1"
  case "$path" in
    REVIEW.md | .claude/rules/*.md | specs-driven/specs/*/spec.md) ;;
    *) return 1 ;;
  esac
  node -e '
    const fs = require("node:fs");
    const crypto = require("node:crypto");
    const resolve = require("node:path").resolve;
    const [path, raw, cwd] = process.argv.slice(1);
    if (resolve(cwd, raw) !== resolve(path)) process.exit(1);
    try {
      const manifest = JSON.parse(fs.readFileSync("specs-driven/manifest.json", "utf8"));
      if (manifest.version !== 1 || !manifest.files || Array.isArray(manifest.files)) process.exit(1);
      if (!fs.existsSync(path) && /^specs-driven\/specs\/[a-zA-Z0-9_-]+\/spec\.md$/.test(path)) process.exit(0);
      if (!Object.hasOwn(manifest.files, path)) process.exit(1);
      const actual = crypto.createHash("sha256").update(fs.readFileSync(path)).digest("hex");
      process.exit(manifest.files[path] === actual ? 0 : 1);
    } catch { process.exit(1); }
  ' "$path" "$2" "${work_dir:-$(repo_root)}"
}

tests_approved_now() {
  load_pr_labels
  has_label tests-approved || return 1
  local actor
  actor="$(label_actor tests-approved || true)"
  is_owner_login "$actor"
}

# L6: a change with acceptance criteria (AC-...) in its spec delta writes tests first.
# Code edits wait for an owner's tests-approved label, whatever .sdk/phase says.
change_has_acs() {
  local folder
  [[ -n "$design" && -f "$design" ]] || return 1
  folder="${design%/design.md}"
  [[ -d "$folder/specs" ]] || return 1
  grep -rqsE '(^|[^A-Za-z0-9])AC-[A-Za-z0-9]' "$folder/specs"
}

tests_gate_on() {
  tdd_on || return 1
  phase_is_tests && return 0
  [[ -n "$design" ]] || return 1
  change_is_fast_fix && return 1
  change_has_acs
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
    mtime="$(stat -c %Y "$cache" 2>/dev/null || stat -f %m "$cache" 2>/dev/null || echo 0)"
    age="$((now - mtime))"
    if [[ "$age" -lt 30 ]] && read_label_cache "$cache"; then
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
  printf 'PR_LABELS=%s\nLABEL_ACTORS=%s\n' "$PR_LABELS" "$LABEL_ACTORS" > "$cache"
}

# The cache is data, never sourced. Values may hold only label and login characters.
read_label_cache() {
  local line key value labels="" actors=""
  while IFS= read -r line; do
    key="${line%%=*}"
    value="${line#*=}"
    [[ "$value" =~ ^[A-Za-z0-9._,=:/@\ \[\]-]*$ ]] || return 1
    case "$key" in
      PR_LABELS) labels="$value" ;;
      LABEL_ACTORS) actors="$value" ;;
      *) return 1 ;;
    esac
  done < "$1"
  PR_LABELS="$labels"
  LABEL_ACTORS="$actors"
  export PR_LABELS LABEL_ACTORS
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

# Temporary scratch files are supported only in an owned, private directory
# under the OS temp root. No symlinks, foreign checkouts, secrets, or operations
# on a directory itself. Repository paths always use the repository policy.
scratch_file() {
  node -e '
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    const [raw, root] = process.argv.slice(1);
    if (!path.isAbsolute(raw) || raw.endsWith("/") || raw.split("/").some(p => p === "..")) process.exit(1);
    const uid = process.getuid();
    const allowed = ["/tmp", "/var/tmp", "/private/var/folders", "/var/folders"];
    const below = (file, dir) => file.startsWith(dir + path.sep);
    const roots = allowed.map(dir => { try { return fs.realpathSync(dir); } catch { return null; } }).filter(Boolean);
    const candidate = path.resolve(raw);
    const osTemp = os.tmpdir();
    const basePaths = [...roots, ...allowed, "/private/tmp", osTemp];
    for (const base of new Set(basePaths.map(p => path.resolve(p)))) {
      if (!below(candidate, base)) continue;
      let real;
      try { real = fs.realpathSync(base); } catch { continue; }
      if (!roots.some(dir => real === dir || below(real, dir))) continue;
      const parts = candidate.slice(base.length + 1).split(path.sep);
      if (parts.some(p => p === ".git" || p === ".sdk" || p === "secrets" || /^\.env(?:\.|$)/i.test(p))) continue;
      const target = path.join(real, ...parts);
      if (target === root || below(target, root)) continue;
      let current = real;
      const privateDir = st => st.uid === uid && (st.mode & 0o077) === 0;
      const gitCheckout = dir => {
        const dotgit = path.join(dir, ".git");
        try {
          const marker = fs.lstatSync(dotgit);
          return !marker.isDirectory() || fs.existsSync(path.join(dotgit, "HEAD"));
        } catch (error) { return error.code !== "ENOENT"; }
      };
      let owned = false;
      let valid = true;
      for (let n = -1; n < parts.length; n += 1) {
        if (n >= 0) current = path.join(current, parts[n]);
        const last = n === parts.length - 1;
        try {
          const st = fs.lstatSync(current);
          if (last ? !st.isFile() || st.uid !== uid || st.nlink !== 1 : !st.isDirectory() || gitCheckout(current)) {
            valid = false; break;
          }
          if (!last && privateDir(st)) owned = true;
        } catch (error) {
          if (error.code === "ENOENT" && owned) break;
          valid = false; break;
        }
      }
      if (valid && owned) process.exit(0);
    }
    process.exit(1);
  ' "$1" "$(repo_root)"
}

check_edit() {
  local path
  if ! path="$(relativize "$1")"; then
    if [[ "${2:-}" == native ]] && is_agent_mode && ! phase_is_ask && scratch_file "$1"; then
      return 0
    fi
    block "escapes repo $1"
  fi
  [[ -n "$path" ]] || return 0
  if is_agent_mode && is_protected_config "$path"; then
    block "protected config $path"
  fi
  if is_agent_mode && [[ "$path" == .worktrees/* ]]; then
    block "$path is in task worktree ${path#.worktrees/}. Fix: open the agent session in that worktree"
  fi
  if is_agent_mode && level_on 4; then
    local cap linked
    cap="$(limit_of sessions 3)"
    linked="$(worktree_count)"
    if [[ "$linked" -gt "$cap" ]]; then
      block "${linked} task worktrees, limit ${cap} per dev (limits.sessions). Fix: finish one and run bash scripts/worktree-prune.sh <name>"
    fi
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
  if level_on 7 && is_migration_path "$path" && ! allow_migrations; then
    block "migration edit $path"
  fi
  if is_agent_mode && phase_is_init; then
    read_only_edit "$path"
    if [[ "${2:-}" == native ]] && init_doc_write "$path" "$(trim "$1")"; then
      return 0
    fi
    block "not an init document $path. Finish /sdk:init before editing source; use sdk init --apply for managed configuration"
  fi
  if ! plan_on; then
    read_only_edit "$path"
    return 0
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
  if tests_gate_on && ! tests_approved_now; then
    block "tests-approved required $path. Write the failing tests first. Fix: an owner adds the tests-approved label"
  fi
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
  # L7 stops edits outside the plan (a tier-0 fix lists each file it touches at any level).
  if [[ -n "$design" && -f "$design" ]] && { level_on 7 || [[ "$fast" -eq 1 ]]; }; then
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
  if glob_hits_secret "$1"; then
    block "secret read $1"
  fi
  if ! path="$(relativize "$1")"; then
    is_agent_mode && scratch_file "$1" && return 0
    block "escapes repo $1"
  fi
  if is_secret_path "$path"; then
    block "secret read $path"
  fi
}

# A glob (.en?, .e*v, secr*/x) that can match a secret file counts as reading it.
glob_hits_secret() {
  local pat="$1" base name
  [[ "$pat" == *[*?[]* ]] || return 1
  base="${pat##*/}"
  # Like bash and ripgrep: a leading * or ? does not match a leading dot.
  [[ "$base" == .* || "$base" == '['* ]] || base=""
  for name in .env .env.local .env.development .env.production .env.test .env.staging; do
    # shellcheck disable=SC2053
    [[ -n "$base" && "$name" == $base ]] && return 0
  done
  [[ "$pat" == */* ]] || return 1
  local dir="${pat%/*}"
  # shellcheck disable=SC2053
  [[ "secrets" == ${dir##*/} ]]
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

each_file() {
  local kind="$1" path
  while IFS= read -r path; do
    [[ -z "$path" ]] && continue
    if [[ "$kind" == edit ]]; then
      check_edit "$path" "${2:-}"
    else
      check_read "$path"
    fi
  done <<< "$files"
}

# Shell analysis (node): every write, delete, and secret-looking word in the command, nested
# $(...), bash -c, and eval included. Output lines: W path | D path | S word | T | X reason.
shell_findings() {
  SDK_CMD="$1" node -e "$SHELL_JS"
}

shell_write() {
  local raw="$1" path
  if ! path="$(relativize "$raw")"; then
    ! phase_is_ask && scratch_file "$raw" && return 0
    block "escapes repo $raw"
  fi
  if [[ -z "$path" ]]; then
    block "the command writes into the repo root ($raw). Fix: name the files, or use the Edit tool"
  fi
  if is_agent_mode && [[ "$path" == specs-driven/changes/* ]]; then
    if [[ "$path" == */proposal.md || -d "$path" || "${path##*/}" != *.* ]]; then
      block "shell write to $path. Fix: write change files with the Edit tool, or run bash scripts/sdk change|fix"
    fi
  fi
  # Absolute, so check_edit does not resolve the repo path against the agent's directory again.
  check_edit "$(repo_root)/$path"
}

shell_delete_tree() {
  local raw="$1" path found
  path="$(relativize "$raw")" || block "escapes repo $raw"
  if [[ -z "$path" ]]; then
    block "destructive command (rm -r $raw)"
  fi
  if tdd_on && [[ -d "$path" ]]; then
    found="$(find "$path" -type f 2>/dev/null | while IFS= read -r f; do is_test_path "$f" && { printf '%s' "$f"; break; }; done)"
    [[ -n "$found" ]] && block "test edit $found"
  fi
  shell_write "$(repo_root)/$path"
}

check_worktree_add() {
  level_on 4 || return 0
  local raw="$1" cap linked main abs row
  if [[ -n "$raw" ]]; then
    IFS= read -r -d '' row < <(git worktree list --porcelain -z 2>/dev/null) || row=""
    main="${row#worktree }"
    abs="$raw"
    [[ "$abs" == /* ]] || abs="${work_dir:-$(repo_root)}/$abs"
    abs="$(collapse_abs "$abs")" || block "could not resolve worktree path"
    if [[ -n "$main" && "$abs" != "$main/.worktrees/"* ]]; then
      return 0
    fi
  fi
  cap="$(limit_of sessions 3)"
  linked="$(worktree_count)"
  if [[ "$linked" -ge "$cap" ]]; then
    block "${linked} task worktrees already, limit ${cap} per dev (limits.sessions). Fix: finish one and run bash scripts/worktree-prune.sh <name>"
  fi
}

check_bash() {
  local command="$1" token findings kind value
  if [[ "$command" =~ mkfs ]] || [[ "$command" =~ dd[[:space:]]+if= ]]; then
    block "destructive command"
  fi
  if [[ "$command" =~ \|[[:space:]]*(sudo[[:space:]]+)?(ba|z|da)?sh([[:space:]]|$) ]] || [[ "$command" =~ curl[^|]*\|[[:space:]]*(ba)?sh ]]; then
    block "pipe to shell"
  fi
  if enforce_on; then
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
  fi
  if is_agent_mode && level_on 8 && [[ "$command" =~ (^|[[:space:];|&])gh[[:space:]]+pr[[:space:]]+merge ]]; then
    block "agents never merge (L8). Fix: a person merges after review"
  fi
  if [[ "$command" =~ (^|[;&|[:space:]])(printenv)([[:space:]]|$) ]] || [[ "$command" =~ (^|[;&|])[[:space:]]*env[[:space:]]*$ ]] || [[ "$command" =~ (^|[;&|])[[:space:]]*env[[:space:]]*\| ]]; then
    block "secret read"
  fi
  if [[ "$command" =~ (^|[[:space:];|&])(echo|printf)[[:space:]].*\$\{?[A-Za-z0-9_]*(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|DATABASE_URL) ]]; then
    block "secret read"
  fi
  if is_agent_mode && [[ "$command" == *"Approved-by:"* ]]; then
    block "Approved-by change"
  fi
  if is_agent_mode && [[ "$command" =~ Kind:[[:space:]]*fix ]]; then
    block "Kind: fix change. Only sdk fix sets it"
  fi
  command -v node >/dev/null 2>&1 || block "node is needed to check this command. Fix: install Node.js"
  local read_only=1
  findings="$(shell_findings "$command")" || block "could not check the command"
  while IFS= read -r token; do
    [[ -n "$token" ]] || continue
    kind="${token%% *}"
    value="${token#* }"
    case "$kind" in
      S)
        if is_secret_path "$value" || is_secret_path "$(basename -- "$value" 2>/dev/null || printf '%s' "$value")"; then
          block "secret read $value"
        fi
        ;;
      X) block "$value" ;;
      A) read_only=0 ;;
    esac
  done <<< "$findings"
  while IFS= read -r token; do
    [[ -n "$token" ]] || continue
    kind="${token%% *}"
    value="${token#* }"
    case "$kind" in
      W) shell_write "$value" ;;
      D) shell_delete_tree "$value" ;;
      T) check_worktree_add "$value" ;;
    esac
  done <<< "$findings"
  if enforce_on && is_migrate_cmd "$command"; then
    local url host
    url="${DATABASE_URL:-}"
    host="$(db_host "$url")"
    if [[ "$host" != localhost && "$host" != 127.0.0.1 ]]; then
      block "non-local migration"
    fi
  fi
  if [[ "$read_only" -eq 0 ]] && bash_needs_allowlist; then
    if phase_is_ask; then
      block "read-only command"
    fi
    block "not approved command. ${GH_APPROVAL_NOTE:-Fix: an owner adds the plan-approved label}"
  fi
  if [[ "$read_only" -eq 0 && -n "$design" ]] && tests_gate_on && ! tests_approved_now; then
    block "tests-approved required. Write the failing tests with the Edit tool and run them. Fix: an owner adds the tests-approved label"
  fi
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

# L3: before a plan is approved (or with no open change) the agent only reads, tests, and
# runs kit commands. Writes are checked against the plan by the shell analysis.
bash_needs_allowlist() {
  phase_is_ask && return 0
  is_agent_mode && phase_is_init && return 0
  plan_on || return 1
  has_open_change || return 0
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
    files="$(printf '%s' "$input" | jq -r '[.tool_input.file_path, .tool_input.path, .tool_input.filePath, .tool_input.notebook_path, .file_path, (.tool_input.operations[]?.path), (.tool_input.paths[]?), .tool_input.glob, (if (.tool_name // "") | test("^(Glob|glob)$") then .tool_input.pattern else null end)] | map(select(type == "string" and . != "")) | unique | .[]')"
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
      const globPattern = /^(Glob|glob)$/.test(data.tool_name || "") ? body.pattern : null;
      for (const value of [body.file_path, body.path, body.filePath, body.notebook_path, data.file_path, body.glob, globPattern, ...(Array.isArray(body.paths) ? body.paths : [])]) {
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
    Bash | bash | shell | execute_bash | executeBash | executePwsh | Shell | run_shell_command) check_bash "$cmd" ;;
    Read | read | fs_read | readFile | readMultipleFiles | Grep | grep | grepSearch | Glob | glob | fileSearch | LS | ls | list | listDirectory | NotebookRead | read_file | search | codebase_search) each_file read ;;
    Edit | Write | MultiEdit | NotebookEdit | fs_write | write | fsWrite | fsAppend | strReplace | edit | edit_file | write_file) each_file edit native ;;
    deleteFile | Delete | delete) each_file edit ;;
    apply_patch) check_patch ;;
    *)
      if [[ -n "$cmd" ]]; then
        check_bash "$cmd"
      elif [[ -n "$files" ]]; then
        each_file read
      fi
      ;;
  esac
}

read -r -d '' SHELL_JS <<'SDK_SHELL_JS' || true
// Reads SDK_CMD and prints one line per finding:
//   W <path>  the command writes or deletes <path>
//   D <path>  recursive delete of <path>
//   S <path>  a path operand to test for secrets
//   A         not on the read/test/kit allowlist
//   T         git worktree add
//   X <why>   block: destructive, unverifiable write, or a kit command agents may not run
const fs = require('fs');
const out = [];
const emit = (kind, value) => out.push(`${kind} ${String(value).replace(/\n/g, ' ')}`);
const GLOB = /[*?[]/;
const SECRET_NAMES = ['.env', '.env.local', '.env.development', '.env.production', '.env.test', '.env.staging'];
const WRITE_API = /writeFile|appendFile|createWriteStream|copyFile|rename|unlink|rmSync|rmdir|\brm\(|truncate|mkdir|symlink|open\([^)]*['"][wax+]|\.write\(|os\.remove|shutil\.|\.write_text|\.write_bytes|File\.write|IO\.write|file_put_contents|-i\b|\bsystem\(|exec(Sync)?\(|spawn(Sync)?\(|subprocess|child_process/;
const AGENT_SDK = new Set(['status', 'check', 'validate', 'doctor', 'audit', 'phase', 'change', 'fix', 'draft', 'map', 'apply', 'archive', 'fill', 'decide', 'help', '--help', '-h', '--version', '-v']);

function lex(text) {
  // -> list of segments; a segment is { words: [{v, dyn}], redirs: [{op, target}] }
  const segs = [];
  let seg = { words: [], redirs: [] };
  let word = null;
  let dyn = false;
  let quoted = false;
  let pendingRedir = null;
  let i = 0;
  const flushWord = () => {
    if (word === null) return;
    if (pendingRedir) {
      if (pendingRedir === '<<' || pendingRedir === '<<-') {
        if (!/^[A-Za-z0-9_]+$/.test(word)) throw new Error('unsupported heredoc delimiter');
        heredocs.push({ tag: word, quoted, tabs: pendingRedir === '<<-' });
      } else seg.redirs.push({ op: pendingRedir, target: word, dyn });
      pendingRedir = null;
    } else seg.words.push({ v: word, dyn });
    word = null;
    dyn = false;
    quoted = false;
  };
  const flushSeg = () => {
    flushWord();
    if (pendingRedir) throw new Error('incomplete redirection');
    if (seg.words.length || seg.redirs.length) segs.push(seg);
    seg = { words: [], redirs: [] };
  };
  const add = (ch) => {
    word = (word ?? '') + ch;
  };
  const readSubst = (open, close) => {
    // returns inner text, i placed after close
    let depth = 1;
    let inner = '';
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\') {
        inner += ch + (text[i + 1] ?? '');
        i += 2;
        continue;
      }
      if (open && text.startsWith(open, i)) depth += 1;
      if (text.startsWith(close, i)) {
        depth -= 1;
        if (depth === 0) {
          i += close.length;
          return inner;
        }
      }
      inner += ch;
      i += 1;
    }
    return inner;
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      if (text[i + 1] === '\n') {
        i += 2;
        continue;
      }
      add(text[i + 1] ?? '');
      quoted = true;
      i += 2;
      continue;
    }
    if (ch === "'") {
      quoted = true;
      const end = text.indexOf("'", i + 1);
      add(end === -1 ? text.slice(i + 1) : text.slice(i + 1, end));
      i = end === -1 ? text.length : end + 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      i += 1;
      word = word ?? '';
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && '"\\$`'.includes(text[i + 1])) {
          add(text[i + 1]);
          i += 2;
          continue;
        }
        if (text.startsWith('$(', i)) {
          i += 2;
          nested.push(readSubst('(', ')'));
          add('$SUBST');
          dyn = true;
          continue;
        }
        if (text[i] === '`') {
          i += 1;
          nested.push(readSubst('', '`'));
          add('$SUBST');
          dyn = true;
          continue;
        }
        if (text[i] === '$' && /[A-Za-z_{]/.test(text[i + 1] || '')) {
          const m = text.slice(i).match(/^\$(\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*)/);
          add(m[0]);
          dyn = true;
          i += m[0].length;
          continue;
        }
        add(text[i]);
        i += 1;
      }
      i += 1;
      continue;
    }
    if (text.startsWith('$(', i)) {
      i += 2;
      nested.push(readSubst('(', ')'));
      add('$SUBST');
      dyn = true;
      continue;
    }
    if (ch === '`') {
      i += 1;
      nested.push(readSubst('', '`'));
      add('$SUBST');
      dyn = true;
      continue;
    }
    if (ch === '$' && /[A-Za-z_{]/.test(text[i + 1] || '')) {
      const m = text.slice(i).match(/^\$(\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*)/);
      add(m[0]);
      dyn = true;
      i += m[0].length;
      continue;
    }
    if (ch === '#' && word === null) {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
      continue;
    }
    if (/\s/.test(ch)) {
      flushWord();
      if (ch === '\n') {
        // Shell input is data through the exact terminator. Arbitrary expansions
        // in unquoted heredocs cannot be reviewed as plain text; quote the tag.
        for (const { tag, quoted, tabs } of heredocs.splice(0)) {
          let found = false;
          while (i < text.length) {
            const start = i + 1;
            const end = text.indexOf('\n', start);
            i = end === -1 ? text.length : end;
            const line = text.slice(start, i);
            if ((tabs ? line.replace(/^\t+/, '') : line) === tag) { found = true; break; }
            if (!quoted && /[$`]/.test(line)) throw new Error('quote the heredoc delimiter to use literal text');
          }
          if (!found) throw new Error('unterminated heredoc');
        }
        flushSeg();
      }
      i += 1;
      continue;
    }
    if (text.startsWith('<(', i) || text.startsWith('>(', i)) throw new Error('process substitution is not supported by the guard');
    const redir = text.slice(i).match(/^(&>>|&>|>>|>\||>&|>|<<<|<<-?|<>|<&|<)/);
    if (redir) {
      // A numeric, unquoted prefix is an fd; otherwise the operator ends the word.
      if (word !== null && !quoted && /^[0-9]+$/.test(word)) { word = null; dyn = false; }
      else flushWord();
      i += redir[0].length;
      while (text[i] === ' ' || text[i] === '\t') i += 1;
      const kind = redir[0];
      if (['>&', '<&'].includes(kind) && /^[0-9-]/.test(text[i] || '')) {
        while (i < text.length && /[0-9-]/.test(text[i])) i += 1;
        continue;
      }
      pendingRedir = kind;
      continue;
    }
    const op = text.slice(i).match(/^(\|\||&&|;;|\|&|[;|&()])/);
    if (op) {
      flushSeg();
      i += op[0].length;
      continue;
    }
    add(ch);
    i += 1;
  }
  flushSeg();
  if (heredocs.length || pendingRedir) throw new Error('incomplete redirection');
  return segs;
}

let nested = [];
let heredocs = [];
const vars = {};

function expand(word) {
  return word.v.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (all, name) => (name in vars ? vars[name] : name === 'HOME' ? '~' : all));
}

function globHitsSecret(word) {
  if (!GLOB.test(word)) return false;
  const parts = word.split('/');
  const base = parts.pop();
  const toRe = (glob) => {
    let re = '';
    for (let k = 0; k < glob.length; k += 1) {
      const c = glob[k];
      if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else if (c === '[') {
        const end = glob.indexOf(']', k + 1);
        if (end === -1) re += '\\[';
        else {
          re += `[${glob.slice(k + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
          k = end;
        }
      } else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`);
  };
  let re;
  try {
    re = toRe(base);
  } catch {
    return true;
  }
  // Like bash without dotglob: a leading wildcard does not match a leading dot.
  const dotOk = base.startsWith('.') || base.startsWith('[');
  if (dotOk && SECRET_NAMES.some((name) => re.test(name))) return true;
  if (parts.some((part) => GLOB.test(part) && (() => { try { return toRe(part).test('secrets'); } catch { return true; } })())) return true;
  return false;
}

function pathLiterals(script) {
  const found = [];
  for (const m of script.matchAll(/(['"`])((?:(?!\1).){1,300})\1/g)) {
    const value = m[2];
    if (/\s/.test(value) || !value) continue;
    if (/[/.]/.test(value) && !/^[a-z]+:\/\//i.test(value) && !/^(utf-?8|ascii|latin1|base64|hex)$/i.test(value)) found.push(value);
  }
  return found;
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function flagsOf(args) {
  const flags = [];
  const rest = [];
  let done = false;
  for (const a of args) {
    if (!done && a === '--') {
      done = true;
      continue;
    }
    if (!done && /^-/.test(a) && a !== '-') flags.push(a);
    else rest.push(a);
  }
  return { flags, rest };
}

function sdkSub(args) {
  const { rest, flags } = flagsOf(args);
  if (args[0] === 'init' && args.length === 2 && ['--plan', '--apply', '--finish', '--review'].includes(args[1])) return '';
  if (args[0] === 'init' && args.length === 3 && args[1] === '--verify' && /^(?:BUILD|FORMAT|LINT|TEST|TYPECHECK)_CMD=.+$/.test(args[2])) return '';
  if (flags.includes('--force')) return 'X sdk --force rewrites kit files. A person runs it';
  const sub = rest[0] || (flags.find((flag) => AGENT_SDK.has(flag)) ?? '');
  if (!sub) return 'X sdk setup is run by a person, not the agent';
  if (sub === 'phase' && rest[1] === 'init' && !(args.length === 2 && args[0] === 'phase' && args[1] === 'init')) return 'X use sdk phase init in the current checkout';
  if (!AGENT_SDK.has(sub) && !((sub === 'level' || sub === 'modules') && rest.length === 1)) {
    return `X sdk ${sub} changes the kit setup (levels, modules, ruleset). A person runs it`;
  }
  return '';
}

// Only a known package-manager test/typecheck shape is eligible. A string in
// commands.env is not itself an authorization to execute arbitrary shell code.
function configuredPnpmCommand(argv) {
  if (argv[0] !== 'pnpm') return false;
  const filtered = argv[1] === '--filter';
  if (filtered && !/^@?[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(argv[2] || '')) return false;
  const action = argv.slice(filtered ? 3 : 1).join(' ');
  const test = filtered && ['test', 'run test'].includes(action);
  const typecheck = action === 'exec tsc --noEmit';
  if (!test && !typecheck) return false;
  try {
    const file = fs.readFileSync('scripts/commands.env', 'utf8');
    const key = test ? 'TEST_CMD=' : 'TYPECHECK_CMD=';
    const raw = file.split(/\r?\n/).find(line => line.startsWith(key));
    const value = raw?.slice(key.length).replace(/\s+# guessed by setup\s*$/i, '').trim();
    return value === argv.join(' ');
  } catch { return false; }
}

function allowedBeforeApproval(seg) {
  if (!seg.words.length || seg.words[0].dyn || /\s/.test(seg.words[0].v)) return false;
  const words = seg.words.map(w => w.v);
  const [cmd, ...args] = words;
  if (cmd === 'find' && args.some(a => /^-(?:exec|ok|delete|fprint|fls)/.test(a))) return false;
  if (cmd === 'sort' && args.some(a => /^-(?:o|-[^=]*output)(?:.|$)/.test(a))) return false;
  if (cmd === 'uniq' && args.filter(a => !a.startsWith('-')).length > 1) return false;
  if (cmd === 'sed' && (args.length < 2 || !/^(?:[0-9]+(?:,[0-9]+)?|\$)p$/.test(args[1]))) return false;
  if (cmd === 'bash' && args[0] === 'scripts/ci-gates.sh' &&
      (args.length > 2 || (args[1] && !/^(?:format|lint|typecheck|test|build|diff|mutation|trace|boundary|prune|plan|lane|all)$/.test(args[1])))) return false;
  if (cmd === 'command' && args[0] === 'npx' && ['vitest', 'jest'].includes(args[1])) return true;
  if (configuredPnpmCommand(words)) return true;
  // Only a strict command name or prefix can enter here. Spaces/operators inside
  // argument values are data; the lexer already handled unquoted operators.
  return /^(cat|ls|rg|grep|egrep|fgrep|echo|printf|pwd|head|tail|wc|true|false|find|tree|stat|file|du|df|which|type|date|sort|uniq|cut|tr|diff|cmp|jq|basename|dirname|realpath|readlink|sed\s+-n|command\s+-v|git\s+(status|diff|log|rev-parse|branch|show|fetch|ls-files|grep|blame|remote|worktree\s+list|config\s+--get|merge-base|describe|shortlog)|gh\s+(pr|issue|run)\s+(view|list|status|diff|checks)|gh\s+auth\s+status|(npm|pnpm|bun)\s+(test|run\s+test([:-][A-Za-z0-9:_-]*)?|ls)|yarn\s+test|npx\s+(vitest|jest)|pytest|python3?\s+-m\s+pytest|go\s+(test|vet)|cargo\s+test|dotnet\s+test|mvn\s+test|gradle\s+test|\.\/gradlew\s+test|bundle\s+exec\s+rspec|rspec|phpunit|(bash\s+)?scripts\/sdk|bash\s+scripts\/ci-gates\.sh|(node|npm|git|gh|python3?|go)\s+--version)(\s[\s\S]*)?$/.test(words.join(' '));
}

function secretPathOperand(path) {
  emit('S', path);
  if (globHitsSecret(path)) emit('X', `secret read (glob ${path} matches a secret file)`);
}

// grep's pattern argument (-e or the first positional argument) is not a file;
// -f takes a file, as do input paths after the pattern.
function searchPathOperands(args) {
  let hasPattern = false;
  let options = true;
  for (let k = 0; k < args.length; k += 1) {
    const arg = args[k];
    if (options && arg === '--') { options = false; continue; }
    if (options && /^(?:-[iEFGPrvwnHzoqcxUas]*e|--regexp)(?:=.*)?$/.test(arg)) {
      if (!arg.includes('=')) k += 1;
      hasPattern = true;
    } else if (options && /^-[iEFGPrvwnHzoqcxUas]*e./.test(arg)) {
      hasPattern = true;
    } else if (options && /^(?:-[iEFGPrvwnHzoqcxUas]*f|--file)(?:=.*)?$/.test(arg)) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++k];
      if (value) secretPathOperand(value);
      hasPattern = true;
    } else if (options && /^-[iEFGPrvwnHzoqcxUas]*f./.test(arg)) {
      secretPathOperand(arg.replace(/^-[iEFGPrvwnHzoqcxUas]*f/, ''));
      hasPattern = true;
    } else if (options && /^-(?:g|-glob|-iglob)(?:=.*)?$/.test(arg)) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[++k];
      if (value) secretPathOperand(value);
    } else if (options && arg.startsWith('-') && arg !== '-') {
      const at = arg.indexOf('=');
      if (at > 0) secretPathOperand(arg.slice(at + 1));
    } else if (!hasPattern) hasPattern = true;
    else secretPathOperand(arg);
  }
}

function analyze(text, depth) {
  if (depth > 4) {
    emit('X', 'command nests too deep to check');
    return;
  }
  nested = [];
  heredocs = [];
  const segs = lex(text);
  const inner = nested;
  for (const seg of segs) {
    if (!allowedBeforeApproval(seg)) emit('A', '');
    segment(seg, depth);
  }
  for (const sub of inner) analyze(sub, depth + 1);
}

function segment(seg, depth) {
  for (const r of seg.redirs) {
    const target = expand({ v: r.target });
    if (r.op === '<<<') continue;
    secretPathOperand(target);
    if (r.op === '<' || r.op === '<&') continue;
    if (['/dev/null', '/dev/stdout', '/dev/stderr'].includes(target)) continue;
    if (r.dyn && /\$/.test(target)) emit('X', `cannot tell where ${r.target} points; write files with the Edit tool`);
    else emit('W', target);
  }
  let words = seg.words.map((w) => ({ ...w, v: expand(w) }));
  while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0].v)) {
    const [name, ...value] = words[0].v.split('=');
    vars[name] = value.join('=');
    words = words.slice(1);
  }
  const WRAP = new Set(['sudo', 'command', 'builtin', 'nice', 'nohup', 'time', 'stdbuf', 'exec', 'env', 'timeout', 'doas']);
  while (words.length && WRAP.has(words[0].v)) {
    const w = words[0].v;
    words = words.slice(1);
    while (words.length && (/^-/.test(words[0].v) || (w === 'timeout' && /^[0-9]/.test(words[0].v)) || (w === 'env' && /=/.test(words[0].v)))) words = words.slice(1);
  }
  if (!words.length) return;
  const name = words[0].v.split('/').pop();
  const args = words.slice(1).map((w) => w.v);
  const { flags, rest } = flagsOf(args);
  if (['rg', 'grep', 'egrep', 'fgrep'].includes(name)) searchPathOperands(args);
  else if (!['echo', 'printf', 'export', 'declare', 'local', 'readonly'].includes(name)) {
    for (const arg of args) {
      secretPathOperand(arg);
      const at = arg.indexOf('=');
      if (at > 0) secretPathOperand(arg.slice(at + 1));
    }
  }
  const write = (p) => emit('W', p);
  if (name === 'export' || name === 'declare' || name === 'local' || name === 'readonly') {
    for (const a of args) if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) vars[a.split('=')[0]] = a.split('=').slice(1).join('=');
    return;
  }
  if (name === 'xargs') {
    const cmd = rest[0] ? rest[0].split('/').pop() : '';
    if (['rm', 'mv', 'cp', 'tee', 'sed', 'touch', 'truncate', 'perl', 'dd', 'ln', 'install', 'chmod'].includes(cmd)) emit('X', `xargs ${cmd} writes files it gets from stdin; name them`);
    return;
  }
  if (name === 'rm' || name === 'unlink' || name === 'rmdir' || name === 'shred') {
    const recursive = flags.some((f) => /^-[A-Za-z]*[rR]/.test(f) || f === '--recursive') || name === 'rmdir';
    for (const p of rest) {
      if (recursive) {
        const bare = p.replace(/\/+$/, '');
        if (!bare || bare === '~' || bare === '.' || bare === '..' || bare === '*' || GLOB.test(p) || /(^|\/)\.\.?(\/|$)/.test(p) || /^\$/.test(p) || bare.startsWith('~')) {
          emit('X', `destructive command (rm -r ${p})`);
        } else emit('D', p);
      } else write(p);
    }
    return;
  }
  if (name === 'mv') {
    const dest = rest[rest.length - 1];
    for (const p of rest.slice(0, -1)) {
      write(p);
      write(dest && isDir(dest) ? `${dest.replace(/\/+$/, '')}/${p.split('/').filter(Boolean).pop()}` : dest);
    }
    return;
  }
  if (name === 'cp' || name === 'ln' || name === 'install' || name === 'rsync' || name === 'scp') {
    const dest = rest[rest.length - 1];
    if (!dest) return;
    const srcs = rest.slice(0, -1);
    if (dest && isDir(dest)) for (const p of srcs) write(`${dest.replace(/\/+$/, '')}/${p.replace(/\/+$/, '').split('/').pop()}`);
    else write(dest);
    if (flags.some((f) => /^-[A-Za-z]*[rRa]/.test(f) || f === '--recursive' || f === '--archive') || name === 'rsync') write(dest);
    return;
  }
  if (name === 'tee' || name === 'touch' || name === 'truncate' || name === 'sponge') {
    for (const p of rest) if (!/^[0-9]+[KMG]?$/.test(p)) write(p);
    return;
  }
  if (name === 'dd') {
    for (const a of args) if (a.startsWith('of=')) write(a.slice(3));
    return;
  }
  if (name === 'sed' || name === 'gsed' || name === 'perl' || name === 'ruby') {
    const inPlace = flags.some((f) => /^-[A-Za-z]*i/.test(f) || f.startsWith('--in-place'));
    const script = flags.some((f) => /^-[A-Za-z]*[eEf]$/.test(f) || f === '--expression');
    if (name !== 'sed' && name !== 'gsed' && flags.some((f) => /^-[A-Za-z]*[eE]$/.test(f)) && !inPlace) {
      const code = rest[0] || '';
      if (WRITE_API.test(code)) inline(code);
      return;
    }
    if (inPlace) for (const p of script ? rest.slice(1) : rest.slice(1)) write(p);
    return;
  }
  if (name === 'awk' || name === 'gawk') {
    if (args.join(' ').includes('inplace')) for (const p of rest.slice(1)) write(p);
    else if (/system\(|>\s*"/.test(rest[0] || '')) inline(rest[0]);
    return;
  }
  if (name === 'curl' || name === 'wget') {
    for (let k = 0; k < args.length; k += 1) if (['-o', '--output', '-O', '--output-document'].includes(args[k]) && args[k + 1] && !(name === 'curl' && args[k] === '-O')) write(args[k + 1]);
    return;
  }
  if (name === 'tar' || name === 'unzip') {
    for (let k = 0; k < args.length; k += 1) if (['-C', '-d', '--directory'].includes(args[k]) && args[k + 1]) write(args[k + 1]);
    if (name === 'unzip' && !args.includes('-d') && !args.includes('-l')) write('.');
    if (name === 'tar' && flags.some((f) => /x/.test(f)) && !args.includes('-C')) write('.');
    return;
  }
  if (name === 'patch') {
    emit('X', 'patch writes files it reads from the diff; edit them with the Edit tool');
    return;
  }
  if (name === 'git') {
    const sub = rest[0] || '';
    const subArgs = args.slice(args.indexOf(sub) + 1);
    const split = flagsOf(subArgs);
    if (sub === 'rm' || sub === 'mv') for (const p of split.rest) write(p);
    if (sub === 'restore') for (const p of split.rest) write(p);
    if (sub === 'checkout' && subArgs.includes('--')) for (const p of subArgs.slice(subArgs.indexOf('--') + 1)) write(p);
    if (sub === 'checkout' && !subArgs.includes('--') && split.rest.length > 1) for (const p of split.rest.slice(1)) write(p);
    if (sub === 'apply' || sub === 'am') emit('X', `git ${sub} writes files from a patch; edit them with the Edit tool`);
    if (sub === 'clean' && split.flags.some((f) => /f/.test(f) || f === '--force')) emit('X', 'destructive command (git clean)');
    if (sub === 'worktree' && subArgs[0] === 'add') {
      let k = 1;
      const consumesValue = new Set(['-b', '-B', '--reason']);
      while (k < subArgs.length && subArgs[k].startsWith('-')) {
        if (subArgs[k] === '--') { k += 1; break; }
        k += consumesValue.has(subArgs[k]) ? 2 : 1;
      }
      emit('T', subArgs[k] || '');
    }
    return;
  }
  if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(name)) {
    const c = flags.findIndex((f) => /^-[A-Za-z]*c$/.test(f));
    if (c !== -1) {
      const idx = args.indexOf(flags[c]);
      if (args[idx + 1] !== undefined) analyze(args[idx + 1], depth + 1);
      return;
    }
    if (rest[0] && /(^|\/)scripts\/sdk$/.test(rest[0])) {
      const why = sdkSub(args.slice(args.indexOf(rest[0]) + 1));
      if (why) emit('X', why.slice(2));
    }
    return;
  }
  if (name === 'eval') {
    analyze(args.join(' '), depth + 1);
    return;
  }
  if (name === 'sdk' || name === 'specs-driven-kit' || (/(^|\/)scripts\/sdk$/.test(words[0].v))) {
    const why = sdkSub(args);
    if (why) emit('X', why.slice(2));
    return;
  }
  if (['npx', 'pnpx', 'bunx'].includes(name) || (['npm', 'pnpm', 'yarn'].includes(name) && ['exec', 'dlx'].includes(rest[0]))) {
    const pkgAt = args.findIndex((a) => /specs-driven-kit/.test(a));
    if (pkgAt !== -1) {
      const why = sdkSub(args.slice(pkgAt + 1));
      if (why) emit('X', why.slice(2));
    }
    return;
  }
  if (['node', 'nodejs', 'deno', 'bun', 'python', 'python3', 'php', 'ruby', 'perl', 'osascript', 'pwsh'].includes(name) || /^python3(\.[0-9]+)?$/.test(name)) {
    const k = args.findIndex((a) => ['-e', '--eval', '-p', '--print', '-c', '-r', 'eval', '-E', '-Command'].includes(a));
    if (k !== -1 && args[k + 1] !== undefined) {
      const code = args[k + 1];
      for (const p of pathLiterals(code)) secretPathOperand(p);
      if (WRITE_API.test(code)) inline(code);
    }
  }
}

function inline(code) {
  const paths = pathLiterals(code);
  if (!paths.length) {
    emit('X', 'inline script writes files, but the guard cannot tell which. Write files with the Edit tool');
    return;
  }
  for (const p of paths) emit('W', p);
}

try {
  analyze(process.env.SDK_CMD || '', 0);
} catch (error) {
  emit('X', `could not parse the command (${error.message})`);
}
process.stdout.write(out.length ? `${out.join('\n')}\n` : '');
SDK_SHELL_JS

mode="${1:-}"
case "$mode" in
  edit) check_edit "${2:-}" ;;
  bash) check_bash "${2:-}" ;;
  commit) check_commit ;;
  ci) check_edit "${2:-}" ;;
  claude | kiro | codex | cursor)
    block_code=2
    input="$(cat || true)"
    # Run from the root of the checkout the agent works in. Claude's hook input `cwd` follows
    # it into a worktree or after `cd`; hooks may start elsewhere (e.g. ${CLAUDE_PROJECT_DIR}).
    hook_cwd="$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",(d)=>{s+=d}).on("end",()=>{try{const c=JSON.parse(s).cwd;if(typeof c==="string")process.stdout.write(c)}catch{}})' 2>/dev/null || true)"
    if [[ -n "$hook_cwd" && -d "$hook_cwd" ]]; then
      cd "$hook_cwd" || exit 2
    fi
    # Relative paths in the tool input are relative to where the agent is; kit files to the root.
    work_dir="$(pwd -P)"
    top="$(git rev-parse --show-toplevel 2>/dev/null || true)"
    if [[ -n "$top" ]]; then
      cd "$top" || exit 2
    fi
    parse_hook "$input"
    dispatch_tool
    ;;
  *)
    printf 'usage: guard.sh edit <path> | bash <cmd> | commit | ci | claude | kiro | codex | cursor\n' >&2
    exit 2
    ;;
esac
