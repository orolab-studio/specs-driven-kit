#!/usr/bin/env bash
# Post one line to a Slack incoming webhook when SLACK_WEBHOOK_URL is set.
set -euo pipefail

# Notifications are L7 (Parallel): silent when `levels:` (schema level-up-2) leaves 7 out.
root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
levels=""
if grep -q '^schema:[[:space:]]*level-up-2' "$root/specs-driven/config.yaml" 2>/dev/null; then
  levels="$(sed -n 's/^levels:[[:space:]]*//p' "$root/specs-driven/config.yaml" 2>/dev/null | head -n 1 | sed 's/[^0-9,]//g' || true)"
fi
if [[ "$levels" =~ ^[1-8](,[1-8])*$ && ",$levels," != *",7,"* ]]; then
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
