#!/usr/bin/env bash
# Post one line to a Slack incoming webhook when SLACK_WEBHOOK_URL is set.
set -euo pipefail

# Notifications are L7. Below that (specs-driven/config.yaml `level:`) stay silent.
root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
level="$(sed -n 's/^level:[[:space:]]*//p' "$root/specs-driven/config.yaml" 2>/dev/null | head -n 1 | tr -d "\"' \r" || true)"
if [[ "$level" =~ ^[1-8]$ && "$level" -lt 7 ]]; then
  exit 0
fi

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
