#!/usr/bin/env bash
# Decide if agent-review should run. Automatic runs are capped; manual triggers are not.
# record: post the hidden <!-- sdk-review-run --> marker for one automatic run.
set -euo pipefail

emit() {
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    printf '%s\n' "$1" >> "$GITHUB_OUTPUT"
  else
    printf '%s\n' "$1"
  fi
}

cap=3
if [[ -f specs-driven/config.yaml ]]; then
  found="$(awk '
    /^review:/ { review = 1; next }
    review && /^[^ \t#]/ { review = 0 }
    review && $1 == "maxAutoRuns:" {
      gsub(/["\047]/, "", $2)
      print $2
      exit
    }
  ' specs-driven/config.yaml)"
  if [[ "$found" =~ ^[0-9]+$ ]]; then
    cap="$found"
  fi
fi

label="${REVIEW_LABEL:-claude-review}"
mention="${MENTION:-claude}"
event="${EVENT_NAME:-}"
mode=auto
case "$event" in
  workflow_dispatch) mode=manual ;;
  pull_request)
    if [[ "${EVENT_ACTION:-}" == labeled && "${LABEL_NAME:-}" == "$label" ]]; then
      mode=manual
    fi
    ;;
  issue_comment | pull_request_review_comment)
    if [[ "${COMMENT_BODY:-}" == *"@${mention} review"* ]]; then
      mode=manual
    fi
    ;;
esac

if [[ "$mode" == manual && ( "$event" == issue_comment || "$event" == pull_request_review_comment ) ]]; then
  sender="${SENDER:-}"
  if [[ -z "$sender" || "$sender" == *'[bot]' ]]; then
    emit "run=false"
    emit "mode=manual"
    emit "cap=${cap}"
    exit 0
  fi
  perm="$(gh api "repos/${GITHUB_REPOSITORY}/collaborators/${sender}/permission" --jq .permission 2>/dev/null || true)"
  case "$perm" in
    admin | maintain | write) ;;
    *)
      printf 'sender %s has %s; need write\n' "$sender" "${perm:-unknown}" >&2
      emit "run=false"
      emit "mode=manual"
      emit "cap=${cap}"
      exit 0
      ;;
  esac
fi

if [[ "${1:-}" == record ]]; then
  [[ "$mode" == auto ]] || exit 0
  gh pr comment "${PR:?}" --body '<!-- sdk-review-run -->' >/dev/null
  exit 0
fi

if [[ "$mode" == manual ]]; then
  emit "run=true"
  emit "mode=manual"
  emit "cap=${cap}"
  exit 0
fi

if ! comments="$(gh api --paginate "repos/${GITHUB_REPOSITORY}/issues/${PR:?}/comments" --jq '.[] .body')"; then
  printf 'could not count review runs\n' >&2
  exit 1
fi
count="$(printf '%s\n' "$comments" | grep -F -c '<!-- sdk-review-run -->' || true)"
if [[ "$count" -ge "$cap" ]]; then
  if ! printf '%s\n' "$comments" | grep -F -q 'auto review limit reached'; then
    gh pr comment "$PR" --body "auto review limit reached (${cap}); re-run by adding label \`${label}\`, commenting \`@${mention} review\`, or Actions > agent-review > Run workflow." >/dev/null
  fi
  emit "run=false"
  emit "mode=auto"
  emit "cap=${cap}"
  exit 0
fi

emit "run=true"
emit "mode=auto"
emit "cap=${cap}"
