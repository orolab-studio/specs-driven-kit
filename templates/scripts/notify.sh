#!/usr/bin/env bash
# Post one line to a Slack incoming webhook when SLACK_WEBHOOK_URL is set.
set -euo pipefail

msg="${1:-specs-driven-kit}"
msg="${msg//\\/}"
msg="${msg//\"/}"
msg="${msg//$'\n'/ }"
if [[ -z "${SLACK_WEBHOOK_URL:-}" ]]; then
  printf 'SLACK_WEBHOOK_URL is empty, skipping\n'
  exit 0
fi
payload="$(printf '{"text":"%s"}' "$msg")"
curl -fsS -X POST -H 'Content-type: application/json' --data "$payload" "$SLACK_WEBHOOK_URL" >/dev/null
