#!/usr/bin/env bash
# CI: lint/type/test when those commands are filled in. Secret scan is gitleaks-action.
# Diff gates run against BASE_REF on a pull request, otherwise github.event.before
# or the merge-base with main. They are not skipped just because the event is a push.
# Optional MUTATION_CMD runs here, never in pre-commit.
set -u
set -o pipefail

root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$root" || exit 1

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

load_review_state() {
  if [[ -z "${GH_TOKEN:-}" || -z "${PR_NUMBER:-}" || -z "${GITHUB_REPOSITORY:-}" ]]; then
    return 0
  fi
  if ! command -v gh >/dev/null 2>&1; then
    printf 'gh is required to verify plan approval\n' >&2
    exit 1
  fi
  local events approver
  events="$(gh api "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/events" --paginate --jq '.[] | select(.event=="labeled") | "\(.label.name)=\(.actor.login)"' || true)"
  LABEL_ACTORS="$(printf '%s\n' "$events" | awk -F= 'NF >= 2 { a[$1] = $2 } END { for (k in a) printf "%s=%s,", k, a[k] }')"
  export LABEL_ACTORS
  approver="$(gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/reviews" --jq '[.[] | select(.state=="APPROVED" and .user.type != "Bot" and (.user.login | endswith("[bot]") | not)) | .user.login] | last // ""' || true)"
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
  if has_label plan-approved && human_login "$actor"; then
    return 0
  fi
  if [[ "${PLAN_HUMAN_APPROVAL:-}" == 1 ]] && human_login "${PLAN_APPROVER:-}"; then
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
  diff | mutation | trace | all) ;;
  *)
    printf 'usage: ci-gates.sh [format|lint|typecheck|test|build|diff|mutation|trace]\n' >&2
    exit 2
    ;;
esac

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
  mb="$(git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD main 2>/dev/null || true)"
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
    if is_test_path "$file"; then
      actor="$(actor_for tests-approved || true)"
      if has_label tests-approved && human_login "$actor"; then
        continue
      fi
      if git diff --diff-filter=D --name-only "$range" -- "$file" | grep -q .; then
        printf 'deleted test %s without a human tests-approved label\n' "$file" >&2
        exit 1
      fi
      if git cat-file -e "${base_commit}:${file}" 2>/dev/null; then
        printf 'edited existing test: %s\n' "$file" >&2
        exit 1
      fi
    fi
  done <<< "$names"

  if printf '%s\n' "$names" | grep -E -q '(^|/)(eslint\.config\.|tsconfig.*\.json|\.eslintrc|ruff\.toml|lefthook\.yml)'; then
    if ! has_label lint-config-approved; then
      printf 'lint config changed without label lint-config-approved\n' >&2
      exit 1
    fi
  fi

  if printf '%s\n' "$names" | grep -E -q '(^|/)proposal\.md$'; then
    if printf '%s\n' "$added" | grep -E -q 'Approved-by:[[:space:]]*[^[:space:]]'; then
      if ! plan_ok; then
        printf 'Approved-by needs a human PR approval or the plan-approved label from a non-bot\n' >&2
        exit 1
      fi
    fi
  fi
fi

if [[ "$part" != all && "$part" != mutation && "$part" != trace ]]; then
  exit 0
fi

mutation_cmd="${MUTATION_CMD:-$(read_env MUTATION_CMD)}"
mutation_min="${MUTATION_MIN:-$(read_env MUTATION_MIN)}"
if [[ -z "$mutation_min" || "$mutation_min" == "<MUTATION_MIN>" ]]; then
  mutation_min=70
fi
if [[ -z "$mutation_cmd" || "$mutation_cmd" == "<MUTATION_CMD>" ]]; then
  printf 'notice: skip mutation (empty)\n'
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

trace_acs() {
  local changes="$root/specs-driven/changes"
  [[ -d "$changes" ]] || return 0
  local acs missing=0 ac file change_dir change_id prefix tests=()
  for change_dir in "$changes"/*; do
    [[ -d "$change_dir" ]] || continue
    change_id="$(basename "$change_dir")"
    [[ "$change_id" == archive ]] && continue
    acs="$(grep -R -h -o -E 'AC-[A-Za-z0-9-]+' "$change_dir" 2>/dev/null || true)"
    while IFS= read -r ac; do
      [[ -z "$ac" ]] && continue
      prefix="AC-${change_id}-"
      if [[ "${ac,,}" != "${prefix,,}"* ]]; then
        printf 'trace: %s must be namespaced as %s...\n' "$ac" "$prefix" >&2
        missing=1
      fi
    done <<< "$acs"
  done
  acs="$(grep -R -h -o -E 'AC-[A-Za-z0-9-]+' "$changes" --exclude-dir=archive 2>/dev/null || true)"
  if [[ -z "$acs" ]]; then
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
  [[ "$missing" -eq 0 ]]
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

if [[ "$part" == all || "$part" == trace ]]; then
  trace_acs || exit 1
fi
