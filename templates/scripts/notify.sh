#!/usr/bin/env bash
# Gửi một dòng tới Slack incoming webhook nếu SLACK_WEBHOOK_URL có giá trị.
set -euo pipefail

msg="${1:-specs-driven-kit}"
if [[ -z "${SLACK_WEBHOOK_URL:-}" ]]; then
  printf 'SLACK_WEBHOOK_URL trống, bỏ qua\n'
  exit 0
fi
payload="$(printf '{"text":"%s"}' "$msg")"
curl -fsS -X POST -H 'Content-type: application/json' --data "$payload" "$SLACK_WEBHOOK_URL" >/dev/null
