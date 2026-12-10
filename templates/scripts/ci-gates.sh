#!/usr/bin/env bash
# CI: lint/type/test when those commands are filled in. Secret scan is the kit's composite action .github/actions/gitleaks (gitleaks CLI, cached).
# Diff gates run against BASE_REF on a pull request, otherwise github.event.before
# or the merge-base with main. They are not skipped just because the event is a push.
# Optional MUTATION_CMD runs here, never in pre-commit.
set -u
set -o pipefail

root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$root" || exit 1
if [[ -f "$root/.worktree.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "$root/.worktree.env"
  set +a
fi

# Level-Up levels (specs-driven/config.yaml `levels: [1, 2, 3]`, schema level-up-2).
# Missing, invalid, or an older schema: all eight on.
# L3: multi-file PRs need an approved plan, plan fits one screen. L5: hotfix lane, suppressions,
# lint-config-approved. L6: test freeze, tests-approved before code, AC trace, mutation.
# L8: boundary check and feature-map drift.
kit_levels=""
if grep -q '^schema:[[:space:]]*level-up-2' "$root/specs-driven/config.yaml" 2>/dev/null; then
  kit_levels="$(sed -n 's/^levels:[[:space:]]*//p' "$root/specs-driven/config.yaml" 2>/dev/null | head -n 1 | sed 's/[^0-9,]//g')"
fi
[[ "$kit_levels" =~ ^[1-8](,[1-8])*$ ]] || kit_levels=1,2,3,4,5,6,7,8
level_on() {
  [[ ",$kit_levels," == *",$1,"* ]]
}

# [estimate] limits from specs-driven/config.yaml `limits:`.
limit_of() {
  local value
  value="$(awk -v k="$1" '/^limits:/ { f = 1; next } f && /^[^ ]/ { f = 0 } f { line = $0; sub(/#.*/, "", line); if (line ~ "^  " k ":") { sub("^  " k ":[[:space:]]*", "", line); gsub(/[^0-9]/, "", line); print line; exit } }' "$root/specs-driven/config.yaml" 2>/dev/null)"
  [[ "$value" =~ ^[1-9][0-9]*$ ]] && printf '%s' "$value" || printf '%s' "$2"
}

run_cmd() {
  local label="$1"
  local value="$2"
  local placeholder="$3"
  if [[ -z "$value" || "$value" == "$placeholder" ]]; then
    printf 'notice: skip %s (empty)\n' "$label"
    return 0
  fi
  bash -lc "$value" || return $?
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

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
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

list_owners() {
  local raw="${OWNERS:-}" item
  if [[ -n "$raw" ]]; then
    while [[ "$raw" == *","* ]]; do
      item="${raw%%,*}"
      printf '%s\n' "$(printf '%s' "$item" | tr '[:upper:]' '[:lower:]')"
      raw="${raw#*,}"
    done
    printf '%s\n' "$(printf '%s' "$raw" | tr '[:upper:]' '[:lower:]')"
  fi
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

# True only for a listed owner. No owner set means nobody can approve: set `owner:` in
# specs-driven/config.yaml (or OWNERS) first.
owner_login() {
  local name="$1" owner
  name="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  name="${name#@}"
  human_login "$name" || return 1
  while IFS= read -r owner; do
    owner="$(trim "$owner")"
    [[ -n "$owner" && "$owner" != *'<'* ]] || continue
    [[ "$owner" == "$name" ]] && return 0
  done < <(list_owners)
  return 1
}

owners_known() {
  local owner
  while IFS= read -r owner; do
    owner="$(trim "$owner")"
    [[ -n "$owner" && "$owner" != *'<'* ]] && return 0
  done < <(list_owners)
  return 1
}

owner_hint() {
  if owners_known; then
    printf 'Fix: an owner adds the %s label\n' "$1" >&2
  else
    printf 'No owner is set, so no label counts. Fix: set owner: <github-login> in specs-driven/config.yaml\n' >&2
  fi
}

actor_for() {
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

is_test_path() {
  case "$1" in
    test/* | tests/* | __tests__/* | */test/* | */tests/* | */__tests__/*) return 0 ;;
    *.test.* | *.spec.* | *_test.* | *Test.* | test_*.py | */test_*.py) return 0 ;;
    *) return 1 ;;
  esac
}

is_baseline() {
  case "$1" in
    *phpstan-baseline* | *phpstan*baseline* | *larastan*baseline*) return 0 ;;
    *) return 1 ;;
  esac
}

# The PR head commit at the time <label> was last added (falls back to the last approved review).
label_sha() {
  local label="$1" when picked="" sha date
  when="$(gh api "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/events" --paginate --jq ".[] | select(.event==\"labeled\" and .label.name==\"$label\") | .created_at" 2>/dev/null | tail -n 1 || true)"
  if [[ -n "$when" ]]; then
    while IFS=$'\t' read -r sha date; do
      [[ -n "$sha" && -n "$date" ]] || continue
      if [[ "$date" == "$when" || "$date" < "$when" ]]; then
        picked="$sha"
      fi
    done < <(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/commits" --paginate --jq '.[] | [.sha, .commit.committer.date] | @tsv' 2>/dev/null || true)
  fi
  if [[ -z "$picked" ]]; then
    picked="$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/reviews" --jq '[.[] | select(.state=="APPROVED") | .commit_id] | last // ""' 2>/dev/null || true)"
  fi
  if [[ -z "$picked" ]]; then
    printf '%s is set but no commit could be resolved\n' "$label" >&2
    printf 'Fix: re-add the %s label on the current head\n' "$label" >&2
    return 1
  fi
  printf '%s' "$picked"
}

load_review_state() {
  if [[ -z "${GH_TOKEN:-}" || -z "${PR_NUMBER:-}" || -z "${GITHUB_REPOSITORY:-}" ]]; then
    return 0
  fi
  if ! command -v gh >/dev/null 2>&1; then
    printf 'gh is required to verify plan approval\n' >&2
    exit 1
  fi
  local events approver when picked sha date
  events="$(gh api "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/events" --paginate --jq '.[] | select(.event=="labeled") | "\(.label.name)=\(.actor.login)"' || true)"
  LABEL_ACTORS="$(printf '%s\n' "$events" | awk -F= 'NF >= 2 { a[$1] = $2 } END { for (k in a) printf "%s=%s,", k, a[k] }')"
  export LABEL_ACTORS
  approver="$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/reviews" --jq '[.[] | select(.state=="APPROVED" and .user.type != "Bot" and (.user.login | endswith("[bot]") | not)) | .user.login] | last // ""' || true)"
  if [[ -z "${TESTS_APPROVED_SHA:-}" ]] && has_label tests-approved; then
    TESTS_APPROVED_SHA="$(label_sha tests-approved)" || exit 1
    export TESTS_APPROVED_SHA
  fi
  if [[ -z "${PLAN_APPROVED_SHA:-}" ]] && has_label plan-approved; then
    PLAN_APPROVED_SHA="$(label_sha plan-approved)" || exit 1
    export PLAN_APPROVED_SHA
  fi
  PLAN_HUMAN_APPROVAL=0
  PLAN_APPROVER=""
  if human_login "$approver"; then
    PLAN_HUMAN_APPROVAL=1
    PLAN_APPROVER="$approver"
  fi
  export PLAN_HUMAN_APPROVAL PLAN_APPROVER
}

plan_ok() {
  local actor
  actor="$(actor_for plan-approved || true)"
  if has_label plan-approved && owner_login "$actor"; then
    return 0
  fi
  if [[ "${PLAN_HUMAN_APPROVAL:-}" == 1 ]] && owner_login "${PLAN_APPROVER:-}"; then
    return 0
  fi
  return 1
}

run_format() { run_cmd format "${FORMAT_CMD:-$(read_env FORMAT_CMD)}" "<FORMAT_CMD>"; }
run_lint() { run_cmd lint "${LINT_CMD:-$(read_env LINT_CMD)}" "<LINT_CMD>"; }
run_typecheck() { run_cmd typecheck "${TYPECHECK_CMD:-$(read_env TYPECHECK_CMD)}" "<TYPECHECK_CMD>"; }
run_test() { run_cmd test "${TEST_CMD:-$(read_env TEST_CMD)}" "<TEST_CMD>"; }
run_build() { run_cmd build "${BUILD_CMD:-$(read_env BUILD_CMD)}" "<BUILD_CMD>"; }

part="${1:-all}"
case "$part" in
  format) run_format || exit $? ;;
  lint) run_lint || exit $? ;;
  typecheck) run_typecheck || exit $? ;;
  test) run_test || exit $? ;;
  build) run_build || exit $? ;;
  diff | mutation | trace | boundary | prune | plan | lane | all) ;;
  *)
    printf 'usage: ci-gates.sh [format|lint|typecheck|test|build|lane|plan|diff|mutation|trace|boundary|prune|all]\n' >&2
    exit 2
    ;;
esac

# L5 hotfix lane. Only the exact `hotfix` label added by an owner opens it; the branch name
# never does. Writes CI_LANE to $GITHUB_ENV for the later steps.
lane_gate() {
  local lane="" actor
  if has_label hotfix; then
    if ! level_on 5; then
      printf 'notice: hotfix label ignored (L5 is off)\n'
    else
      load_review_state
      actor="$(actor_for hotfix || true)"
      if ! owner_login "$actor"; then
        printf 'hotfix label was added by %s, not an owner\n' "${actor:-an unknown user}" >&2
        owner_hint hotfix
        return 1
      fi
      lane=hotfix
      printf 'hotfix lane (label by %s). Open the follow-up PR (typecheck, build, mutation, boundary) within %s day(s).\n' "$actor" "$(limit_of hotfixFollowupDays 1)"
    fi
  fi
  [[ -n "$lane" ]] || printf 'lane: normal\n'
  if [[ -n "${GITHUB_ENV:-}" ]]; then
    printf 'CI_LANE=%s\n' "$lane" >> "$GITHUB_ENV"
  fi
}

if [[ "$part" == lane ]]; then
  lane_gate || exit 1
  exit 0
fi

suggest_mutation() {
  if [[ -f package.json ]]; then
    printf 'npx stryker run'
  elif [[ -f pyproject.toml || -f requirements.txt || -f setup.py ]]; then
    printf 'mutmut run'
  elif [[ -f pom.xml || -f build.gradle || -f build.gradle.kts ]]; then
    printf 'mvn org.pitest:pitest-maven:mutationCoverage'
  elif [[ -f go.mod ]]; then
    printf 'go-mutesting ./...'
  else
    printf 'set MUTATION_CMD'
  fi
}

suggest_boundary() {
  if [[ -f package.json ]]; then
    printf 'npx depcruise --validate .dependency-cruiser.cjs'
  elif [[ -f pyproject.toml || -f requirements.txt || -f setup.py ]]; then
    printf 'lint-imports'
  elif [[ -f pom.xml || -f build.gradle || -f build.gradle.kts ]]; then
    printf 'mvn -Dtest=ArchitectureTest test'
  elif [[ -f go.mod ]]; then
    printf 'go-arch-lint check'
  else
    printf 'set BOUNDARY_CMD'
  fi
}

prune_report() {
  printf 'prune: report only\n'
  local skills name text
  text="$(cat "$root/AGENTS.md" "$root/specs-driven/PLAYBOOK.md" 2>/dev/null || true)"
  for skills in "$root/skills" "$root/.claude/skills" "$root/.agents/skills" "$root/.cursor/skills" "$root/.kiro/skills"; do
    [[ -d "$skills" && ! -L "$skills" ]] || continue
    for name in "$skills"/*; do
      [[ -d "$name" && ! -L "$name" ]] || continue
      name="$(basename "$name")"
      if [[ "$name" == debug-fix || "$name" == hotfix || "$name" == pr-evidence ]]; then
        printf 'unused skill %s (replaced; safe to delete)\n' "$name"
      elif ! printf '%s\n' "$text" | grep -q "$name"; then
        printf 'unused skill %s\n' "$name"
      fi
    done
  done
  local mcp key
  for mcp in .mcp.json .kiro/settings/mcp.json .cursor/mcp.json; do
    [[ -f "$mcp" ]] || continue
    if command -v node >/dev/null 2>&1; then
      while IFS= read -r key; do
        [[ -n "$key" ]] || continue
        if ! grep -R -q --exclude-dir=.git --exclude="$(basename "$mcp")" -F "$key" "$root" 2>/dev/null; then
          printf 'unused mcp %s in %s\n' "$key" "$mcp"
        fi
      done < <(node -e 'const fs=require("fs"); const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); for (const k of Object.keys(j.mcpServers||{})) console.log(k)' "$mcp")
    fi
  done
}

if [[ "$part" == prune ]]; then
  prune_report
  exit 0
fi

fix_field() {
  sed -n "s/^$1:[[:space:]]*//p" "$2" | head -n 1 | tr -d '[:space:]'
}

# Same rule as guard.sh: a tier-0, low-risk `sdk fix` change (Kind: fix) with no spec delta and no tasks
# needs no plan-approved label; the PR review approves it.
change_is_fast_fix() {
  local folder="$1" proposal="$1/proposal.md"
  [[ -f "$proposal" && -f "$folder/design.md" ]] || return 1
  [[ "$(fix_field Kind "$proposal")" == fix ]] || return 1
  [[ "$(fix_field Tier "$proposal")" == tier-0 ]] || return 1
  [[ "$(fix_field Risk "$proposal")" == low ]] || return 1
  [[ -e "$folder/tasks.md" ]] && return 1
  if [[ -d "$folder/specs" ]] && [[ -n "$(find "$folder/specs" -type f 2>/dev/null | head -n 1)" ]]; then
    return 1
  fi
  return 0
}

# CI, lint and type config, agent and kit files, and current specs.
fix_needs_plan() {
  case "$1" in
    scripts/* | lefthook.yml | .githooks/* | CODEOWNERS | .github/* | .gitattributes | .gitleaks.toml | .gitleaksignore | .semgrep* | .devcontainer/* | .mcp.json) return 0 ;;
    AGENTS.md | CLAUDE.md | GEMINI.md | REVIEW.md | GOVERNANCE.md | .claude/* | .cursor/* | .kiro/* | .codex/* | .agents/* | skills/*) return 0 ;;
    specs-driven/changes/*) return 1 ;;
    specs-driven/specs/* | specs-driven/*.md | specs-driven/*.yaml) return 0 ;;
    eslint.config.* | */eslint.config.* | .eslintrc* | */.eslintrc* | tsconfig*.json | */tsconfig*.json) return 0 ;;
    .prettierrc* | */.prettierrc* | prettier.config.* | biome.json | biome.jsonc | */biome.json | */biome.jsonc) return 0 ;;
    ruff.toml | */ruff.toml | .golangci* | .stylelintrc* | .rubocop.yml | phpstan*.neon* | .dependency-cruiser* | stryker.conf* | .importlinter) return 0 ;;
    *) return 1 ;;
  esac
}

change_folder() {
  local id="$1" dir
  if [[ -d "$root/specs-driven/changes/$id" ]]; then
    printf '%s' "$root/specs-driven/changes/$id"
    return 0
  fi
  for dir in "$root"/specs-driven/changes/archive/*-"$id"; do
    if [[ -d "$dir" ]]; then
      printf '%s' "$dir"
      return 0
    fi
  done
}

fix_plan_ok() {
  if [[ -z "${LABEL_ACTORS:-}" && -z "${GH_TOKEN:-}" ]]; then
    has_label plan-approved
    return
  fi
  plan_ok
}

plan_gate() {
  local changes="$root/specs-driven/changes" change_dir id file failed=0 real=0 proposal
  [[ -d "$changes" ]] || return 0
  for change_dir in "$changes"/*; do
    [[ -d "$change_dir" ]] || continue
    id="$(basename "$change_dir")"
    [[ "$id" == archive ]] && continue
    real=0
    while IFS= read -r file; do
      [[ -f "$file" ]] || continue
      if grep -q -E '<(OBSERVABLE_RESULT|TITLE|TRIGGER|RESPONSE|ONE_SENTENCE|PATH)>' "$file"; then
        continue
      fi
      real=1
      if grep -q '^### REQ-' "$file"; then
        if ! grep -q -i '\bshall\b' "$file"; then
          printf 'plan: %s missing shall\n' "$id" >&2
          failed=1
        fi
        if ! grep -q -i -E '\b(when|if|while|where|unless|after|before)\b' "$file"; then
          printf 'plan: %s has no trigger\n' "$id" >&2
          failed=1
        fi
      fi
    done < <(find "$change_dir" -type f -name '*.md')
    [[ "$real" -eq 0 ]] && continue
    if level_on 3; then
      local lines max_lines
      max_lines="$(limit_of planLines 70)"
      lines="$(cat "$change_dir/proposal.md" "$change_dir/design.md" 2>/dev/null | grep -c '[^[:space:]]' || true)"
      if [[ "${lines:-0}" -gt "$max_lines" ]]; then
        printf 'plan: %s proposal + design is %s lines; one screen is %s (limits.planLines)\n' "$id" "$lines" "$max_lines" >&2
        printf 'Fix: cut the plan to files, interfaces, and how to verify; split the change if it still does not fit\n' >&2
        failed=1
      fi
    fi
    if level_on 6; then
      local max_ac
      max_ac="$(limit_of maxCriteria 7)"
      while IFS= read -r file; do
        if ! awk -v max="$max_ac" -v id="$id" '
          /^### REQ-/ { if (n > max) { print "plan: " id " " req " has " n " acceptance criteria; split it (limits.maxCriteria " max ")" > "/dev/stderr"; bad = 1 } req = $2; n = 0; next }
          /^- AC-/ { n++ }
          END { if (n > max) { print "plan: " id " " req " has " n " acceptance criteria; split it (limits.maxCriteria " max ")" > "/dev/stderr"; bad = 1 } exit bad }
        ' "$file"; then
          failed=1
        fi
      done < <(find "$change_dir/specs" -type f -name '*.md' 2>/dev/null)
    fi
    if change_is_fast_fix "$change_dir"; then
      printf 'notice: %s is a tier-0 fix; the PR review is its approval\n' "$id"
    fi
    proposal="$change_dir/proposal.md"
    if [[ -f "$proposal" ]] && grep -q -E '^Risk:[[:space:]]*(med|high)[[:space:]]*$' "$proposal"; then
      if ! grep -R -q -E '^Flag:[[:space:]]*(none|[A-Za-z0-9_-]+)[[:space:]]*$' "$change_dir"; then
        printf 'plan: %s needs Flag: <name> or Flag: none\n' "$id" >&2
        failed=1
      fi
    fi
  done
  [[ "$failed" -eq 0 ]]
}

if [[ "$part" == plan ]]; then
  plan_gate || exit 1
  exit 0
fi

if [[ "$part" == all ]]; then
  run_format || exit $?
  run_lint || exit $?
  run_typecheck || exit $?
  run_test || exit $?
  run_build || exit $?
fi

range=""
base="${BASE_REF:-}"
before="${BEFORE_SHA:-}"
zero="0000000000000000000000000000000000000000"
if [[ -n "$base" ]] && git rev-parse --verify "$base" >/dev/null 2>&1; then
  range="${base}...HEAD"
elif [[ -n "$before" && "$before" != "$zero" ]] && git rev-parse --verify "$before" >/dev/null 2>&1; then
  range="${before}...HEAD"
else
  mb=""
  for candidate in origin/HEAD origin/main origin/master origin/trunk main master trunk; do
    mb="$(git merge-base HEAD "$candidate" 2>/dev/null || true)"
    [[ -n "$mb" ]] && break
  done
  head_sha="$(git rev-parse HEAD 2>/dev/null || true)"
  if [[ -n "$mb" && "$mb" != "$head_sha" ]]; then
    range="${mb}...HEAD"
  elif git rev-parse --verify HEAD~1 >/dev/null 2>&1; then
    range="HEAD~1...HEAD"
  fi
fi

if [[ "$part" == mutation ]]; then
  range=""
fi

if [[ "$part" == trace ]]; then
  range=""
fi

run_diff=0
if [[ "$part" == all || "$part" == diff ]]; then
  run_diff=1
fi

if [[ "$run_diff" -eq 0 ]]; then
  printf 'notice: skip diff gates\n'
elif [[ -z "$range" ]]; then
  printf 'no parent commit; diff gates have nothing to compare\n'
else
  load_review_state
  base_commit="${range%%...*}"
  diff="$(git diff -U0 "$range" || true)"
  added="$(printf '%s\n' "$diff" | grep -E '^\+' | grep -vE '^\+\+\+' || true)"
  if printf '%s\n' "$added" | grep -E -q 'eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|@SuppressWarnings|phpcs:ignore|rubocop:disable|# noqa|\bnoqa\b|\bnolint\b'; then
    printf 'new suppression\n' >&2
    exit 1
  fi

  names="$(git diff --name-only "$range" || true)"
  while IFS= read -r file; do
    [[ -z "$file" ]] && continue
    if is_baseline "$file"; then
      plus="$(git diff -U0 "$range" -- "$file" | grep -cE '^\+[^+]' || true)"
      minus="$(git diff -U0 "$range" -- "$file" | grep -cE '^-[^-]' || true)"
      if [[ "${plus:-0}" -gt "${minus:-0}" ]]; then
        printf 'baseline grew: %s\n' "$file" >&2
        exit 1
      fi
    fi
    if level_on 6 && is_test_path "$file"; then
      actor="$(actor_for tests-approved || true)"
      if has_label tests-approved && owner_login "$actor"; then
        sha="${TESTS_APPROVED_SHA:-}"
        if [[ -n "$sha" ]]; then
          if git cat-file -e "${sha}:${file}" 2>/dev/null; then
            if ! git diff --quiet "$sha" HEAD -- "$file"; then
              printf 'edited test after tests-approved: %s\n' "$file" >&2
              printf 'Fix: revert the test or ask an owner to review the new diff\n' >&2
              exit 1
            fi
          else
            printf 'test added after tests-approved: %s\n' "$file" >&2
            exit 1
          fi
        fi
        continue
      fi
      if git diff --diff-filter=D --name-only "$range" -- "$file" | grep -q .; then
        printf 'deleted test %s without an owner tests-approved label\n' "$file" >&2
        exit 1
      fi
      if git cat-file -e "${base_commit}:${file}" 2>/dev/null; then
        printf 'edited existing test: %s\n' "$file" >&2
        exit 1
      fi
    fi
  done <<< "$names"

  if level_on 5 && printf '%s\n' "$names" | grep -E -q '(^|/)(eslint\.config\.|tsconfig.*\.json|\.eslintrc|ruff\.toml|lefthook\.yml|biome\.jsonc?|\.prettierrc|prettier\.config\.|\.golangci|\.stylelintrc|\.rubocop\.yml|phpstan.*\.neon|\.dependency-cruiser|stryker\.conf|\.importlinter|\.gitleaks\.toml)'; then
    if ! has_label lint-config-approved; then
      printf 'lint config changed without label lint-config-approved\n' >&2
      exit 1
    fi
    if [[ -n "${LABEL_ACTORS:-}" || -n "${GH_TOKEN:-}" ]]; then
      actor="$(actor_for lint-config-approved || true)"
      if ! owner_login "$actor"; then
        printf 'lint-config-approved must be added by an owner\n' >&2
        owner_hint lint-config-approved
        exit 1
      fi
    fi
  fi

  # Source files: not tests, not docs, not kit or change files, not lockfiles.
  source_files="$(printf '%s\n' "$names" | while IFS= read -r file; do
    [[ -n "$file" ]] || continue
    is_test_path "$file" && continue
    case "$file" in
      specs-driven/* | *.md | *.lock | package-lock.json | pnpm-lock.yaml | go.sum) continue ;;
    esac
    printf '%s\n' "$file"
  done)"
  source_count="$(printf '%s\n' "$source_files" | grep -c . || true)"
  pr_context=0
  [[ -n "${PR_NUMBER:-}${PR_LABELS:-}${LABEL_ACTORS:-}" ]] && pr_context=1
  # Changes this PR touches (open or just archived).
  diff_changes=""
  while IFS= read -r file; do
    if [[ "$file" =~ ^specs-driven/changes/archive/[0-9-]+-([^/]+)/ ]] || [[ "$file" =~ ^specs-driven/changes/([^/]+)/ ]]; then
      cid="${BASH_REMATCH[1]}"
      [[ "$cid" == archive || " $diff_changes " == *" $cid "* ]] || diff_changes+=" $cid"
    fi
  done <<< "$names"

  # L3: a PR that edits two or more source files needs an approved plan (or is a tier-0 fix).
  if level_on 3 && [[ "$pr_context" -eq 1 && "${source_count:-0}" -ge 2 && "${CI_LANE:-}" != hotfix && "${PR_AUTHOR:-}" != *'[bot]' ]]; then
    planned=0
    for cid in $diff_changes; do
      folder="$(change_folder "$cid")"
      [[ -n "$folder" && -f "$folder/design.md" ]] || continue
      if change_is_fast_fix "$folder" || plan_ok; then
        planned=1
      fi
    done
    if [[ "$planned" -eq 0 ]]; then
      printf 'plan-first: this PR edits %s source files without an approved plan\n' "$source_count" >&2
      if [[ -z "$diff_changes" ]]; then
        printf 'Fix: /sdk:new (or /sdk:fix for a tier-0 fix), then an owner adds plan-approved\n' >&2
      else
        owner_hint plan-approved
      fi
      exit 1
    fi
  fi

  # L3: the plan an owner approved is the plan that ships. Plan edits after plan-approved need a new label.
  if level_on 3 && [[ -n "${PLAN_APPROVED_SHA:-}" && "${CI_LANE:-}" != hotfix ]]; then
    if ! git cat-file -e "${PLAN_APPROVED_SHA}^{commit}" 2>/dev/null; then
      printf 'plan-approved commit %s is not in this checkout. Fix: actions/checkout with fetch-depth: 0\n' "$PLAN_APPROVED_SHA" >&2
      exit 1
    fi
    for cid in $diff_changes; do
      folder="$(change_folder "$cid")"
      [[ -n "$folder" ]] || continue
      change_is_fast_fix "$folder" && continue
      replanned="$(git diff --name-only "$PLAN_APPROVED_SHA" HEAD -- "specs-driven/changes/$cid/proposal.md" "specs-driven/changes/$cid/design.md" "specs-driven/changes/$cid/specs" 2>/dev/null || true)"
      if [[ -n "$replanned" ]]; then
        printf 'plan changed after plan-approved (%s):\n%s\n' "$cid" "$replanned" >&2
        printf 'Fix: an owner reviews the new plan, removes plan-approved, and adds it again\n' >&2
        exit 1
      fi
    done
  fi

  # L6: a change with acceptance criteria writes tests first; code needs an owner tests-approved.
  if level_on 6 && [[ "$pr_context" -eq 1 && "${source_count:-0}" -ge 1 && "${CI_LANE:-}" != hotfix ]]; then
    with_acs=""
    for cid in $diff_changes; do
      folder="$(change_folder "$cid")"
      [[ -n "$folder" ]] || continue
      change_is_fast_fix "$folder" && continue
      if [[ -d "$folder/specs" ]] && grep -rqsE '(^|[^A-Za-z0-9])AC-[A-Za-z0-9]' "$folder/specs"; then
        with_acs+=" $cid"
      fi
    done
    if [[ -n "$with_acs" ]]; then
      actor="$(actor_for tests-approved || true)"
      if ! has_label tests-approved || { [[ -n "${LABEL_ACTORS:-}${GH_TOKEN:-}" ]] && ! owner_login "$actor"; }; then
        printf 'tests-approved required:%s has acceptance criteria and this PR edits code\n' "$with_acs" >&2
        owner_hint tests-approved
        exit 1
      fi
    fi
  fi

  # A tier-0 fix skips plan-approved, so CI checks it does not also edit CI, lint, or kit files.
  fix_ids=""
  while IFS= read -r file; do
    [[ "$file" =~ ^specs-driven/changes/([^/]+)/ ]] || continue
    fix_id="${BASH_REMATCH[1]}"
    [[ "$fix_id" == archive || " $fix_ids " == *" $fix_id "* ]] && continue
    change_is_fast_fix "$root/specs-driven/changes/$fix_id" && fix_ids+=" $fix_id"
  done <<< "$names"
  if [[ -n "$fix_ids" ]] && ! fix_plan_ok; then
    while IFS= read -r file; do
      [[ -n "$file" ]] || continue
      if fix_needs_plan "$file"; then
        printf 'fix%s edits %s without plan-approved\n' "$fix_ids" "$file" >&2
        printf 'Fix: an owner adds the plan-approved label, or move that edit to its own change\n' >&2
        exit 1
      fi
    done <<< "$names"
  fi

  while IFS= read -r file; do
    [[ "$file" == */proposal.md ]] || continue
    if git show "HEAD:${file}" 2>/dev/null | grep -q '^Risk:[[:space:]]*high'; then
      if ! plan_ok; then
        printf 'Risk: high needs an owner plan-approved label or a code-owner approval\n' >&2
        printf 'Fix: an owner adds the plan-approved label\n' >&2
        exit 1
      fi
    fi
  done <<< "$names"

  if printf '%s\n' "$names" | grep -E -q '(^|/)proposal\.md$'; then
    if printf '%s\n' "$added" | grep -E -q 'Approved-by:[[:space:]]*[^[:space:]]'; then
      if ! plan_ok; then
        printf 'Approved-by needs a human PR approval or the plan-approved label from a non-bot\n' >&2
        exit 1
      fi
    fi
  fi
fi

if [[ "$part" != all && "$part" != mutation && "$part" != trace && "$part" != boundary ]]; then
  exit 0
fi

hotfix_owner_ok() {
  if [[ -n "${LABEL_ACTORS:-}${GH_TOKEN:-}" ]]; then
    load_review_state
    if ! has_label hotfix || ! owner_login "$(actor_for hotfix || true)"; then
      printf 'hotfix lane needs the hotfix label from an owner\n' >&2
      owner_hint hotfix
      exit 1
    fi
  fi
}

if [[ ("$part" == all || "$part" == boundary) ]] && ! level_on 8; then
  printf 'notice: skip boundary (L8 is off)\n'
elif [[ "$part" == all || "$part" == boundary ]]; then
  if [[ "${CI_LANE:-}" == hotfix ]]; then
    hotfix_owner_ok
    printf 'notice: skip boundary (hotfix)\n'
  else
    boundary_cmd="${BOUNDARY_CMD:-$(read_env BOUNDARY_CMD)}"
    if [[ -z "$boundary_cmd" || "$boundary_cmd" == "<BOUNDARY_CMD>" ]]; then
      printf 'notice: skip boundary (empty). Suggested: %s\n' "$(suggest_boundary)"
    else
      bash -lc "$boundary_cmd" || exit $?
    fi
  fi
fi

if [[ "$part" == boundary ]]; then
  exit 0
fi

# Mutation runs for `mutation` and `all` only (never for `trace`).
run_mutation() {
mutation_cmd="${MUTATION_CMD:-$(read_env MUTATION_CMD)}"
mutation_min="${MUTATION_MIN:-$(read_env MUTATION_MIN)}"
if [[ -z "$mutation_min" || "$mutation_min" == "<MUTATION_MIN>" ]]; then
  mutation_min="$(limit_of mutationMin 70)"
fi
if ! level_on 6; then
  printf 'notice: skip mutation (L6 is off)\n'
  mutation_cmd=""
  mutation_off=1
elif [[ "${CI_LANE:-}" == hotfix ]]; then
  hotfix_owner_ok
  printf 'notice: skip mutation (hotfix)\n'
  mutation_cmd=""
fi
if [[ -z "$mutation_cmd" || "$mutation_cmd" == "<MUTATION_CMD>" ]]; then
  if [[ "${CI_LANE:-}" != hotfix && -z "${mutation_off:-}" ]]; then
    printf 'notice: skip mutation (empty). Suggested: %s\n' "$(suggest_mutation)"
  fi
else
  mutation_out="$(bash -lc "$mutation_cmd" 2>&1)" || {
    printf '%s\n' "$mutation_out" >&2
    exit 1
  }
  score=""
  score_regex="${MUTATION_SCORE_REGEX:-$(read_env MUTATION_SCORE_REGEX)}"
  if [[ -n "$score_regex" && "$score_regex" != "<MUTATION_SCORE_REGEX>" ]]; then
    while IFS= read -r line; do
      if [[ "$line" =~ $score_regex ]]; then
        if [[ -n "${BASH_REMATCH[1]:-}" ]]; then
          score="${BASH_REMATCH[1]}"
        else
          score="${BASH_REMATCH[0]}"
        fi
      fi
    done <<< "$mutation_out"
    score="${score%%%}"
  else
    score="$(printf '%s\n' "$mutation_out" | sed -n 's/.*MUTATION_SCORE=\([0-9][0-9.]*\).*/\1/p' | tail -n 1)"
  fi
  if [[ -z "$score" ]]; then
    score="$(printf '%s\n' "$mutation_out" | grep -vi 'processed' | grep -Ei 'mutation score|msi:|killed' | grep -oE '[0-9]+(\.[0-9]+)?%' | tail -n 1 | tr -d '%' || true)"
  fi
  if [[ -z "$score" ]]; then
    printf 'mutation score not found\n' >&2
    exit 1
  fi
  if ! awk -v s="$score" -v m="$mutation_min" 'BEGIN { exit !(s+0 >= m+0) }'; then
    printf 'mutation %s is below %s\n' "$score" "$mutation_min" >&2
    exit 1
  fi
fi
}

if [[ "$part" == all || "$part" == mutation ]]; then
  run_mutation
fi

untouched_template() {
  [[ -f "$1" ]] || return 1
  grep -q -E '<(OBSERVABLE_RESULT|TITLE|TRIGGER|RESPONSE|ONE_SENTENCE|PATH)>' "$1"
}

trace_acs() {
  local changes="$root/specs-driven/changes"
  # AC ids in test names are L6; without it only the feature-map drift check (L8) runs.
  if ! level_on 6; then
    feature_map_drift
    return
  fi
  if [[ ! -d "$changes" ]]; then
    feature_map_drift
    return
  fi
  local acs missing=0 ac file change_dir change_id prefix tests=()
  for change_dir in "$changes"/*; do
    [[ -d "$change_dir" ]] || continue
    change_id="$(basename "$change_dir")"
    [[ "$change_id" == archive ]] && continue
    acs=""
    local candidate saw=0
    while IFS= read -r candidate; do
      [[ -f "$candidate" ]] || continue
      if untouched_template "$candidate"; then
        continue
      fi
      saw=1
      acs+=$'\n'"$(grep -h -o -E 'AC-[A-Za-z0-9-]+' "$candidate" 2>/dev/null || true)"
    done < <(find "$change_dir" -type f -name '*.md')
    if [[ "$saw" -eq 0 ]]; then
      printf 'notice: skip untouched template delta %s\n' "$change_id"
      continue
    fi
    while IFS= read -r ac; do
      [[ -z "$ac" ]] && continue
      prefix="AC-${change_id}-"
      if [[ "${ac,,}" != "${prefix,,}"* ]]; then
        printf 'trace: %s must be namespaced as %s...\n' "$ac" "$prefix" >&2
        missing=1
      fi
    done <<< "$acs"
  done
  acs=""
  while IFS= read -r file; do
    [[ -f "$file" ]] || continue
    untouched_template "$file" && continue
    acs+=$'\n'"$(grep -h -o -E 'AC-[A-Za-z0-9-]+' "$file" 2>/dev/null || true)"
  done < <(find "$changes" -type f -name '*.md' ! -path '*/archive/*')
  if [[ -z "$acs" ]]; then
    feature_map_drift || missing=1
    [[ "$missing" -eq 0 ]]
    return
  fi
  while IFS= read -r file; do
    [[ -z "$file" ]] && continue
    tests+=("$file")
  done < <(find "$root" -type f \
    ! -path "$root/.git/*" \
    ! -path "$root/.worktrees/*" \
    ! -path "$root/node_modules/*" \
    ! -path "$root/specs-driven/*" \
    \( -path '*/test/*' -o -path '*/tests/*' -o -path '*/__tests__/*' \
    -o -name '*.test.*' -o -name '*.spec.*' -o -name '*_test.*' -o -name '*Test.*' -o -name 'test_*.py' \))
  while IFS= read -r ac; do
    [[ -z "$ac" ]] && continue
    if ! ac_in_title "$ac" "${tests[@]}"; then
      printf 'trace: %s is not in a test name or describe\n' "$ac" >&2
      missing=1
    fi
  done <<< "$acs"
  if ! feature_map_drift; then
    missing=1
  fi
  [[ "$missing" -eq 0 ]]
}

feature_map_drift() {
  local map="$root/specs-driven/feature-map.md" req
  level_on 8 || return 0
  [[ -f "$map" ]] || return 0
  [[ -d "$root/specs-driven/specs" ]] || return 0
  while IFS= read -r req; do
    [[ -n "$req" ]] || continue
    if ! grep -F -q "$req" "$map"; then
      printf 'feature map drift: %s missing from specs-driven/feature-map.md\n' "$req" >&2
      printf 'Fix: /sdk:done\n' >&2
      return 1
    fi
  done < <(grep -R -h -o -E 'REQ-[A-Za-z0-9-]+' "$root/specs-driven/specs" 2>/dev/null || true)
  return 0
}

ac_in_title() {
  local ac="$1" file base line
  shift
  for file in "$@"; do
    [[ -n "$file" ]] || continue
    base="$(basename "$file")"
    if [[ "$base" == *"$ac"* ]]; then
      return 0
    fi
    while IFS= read -r line; do
      [[ "$line" == *"$ac"* ]] || continue
      if [[ "$line" =~ (it|test|describe|context|specify)[[:space:]]*\( ]] || [[ "$line" =~ (def|func)[[:space:]]+test_ ]] || [[ "$line" =~ func[[:space:]]+Test ]]; then
        return 0
      fi
    done < "$file"
  done
  return 1
}

if [[ "$part" == all || "$part" == plan ]]; then
  plan_gate || exit 1
fi
if [[ "$part" == all || "$part" == trace ]] && ! level_on 6 && ! level_on 8; then
  printf 'notice: skip trace (L6 and L8 are off)\n'
elif [[ "$part" == all || "$part" == trace ]]; then
  trace_acs || exit 1
fi
