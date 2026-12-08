#!/usr/bin/env bash
# 1 task = 1 worktree = 1 branch. At most 3 worktrees besides the main tree [estimate].
# Copy .env when it exists (it is gitignored). Install deps from the npm/pnpm cache when package.json exists.
# Write PORT, DB_SCHEMA, REDIS_PREFIX, and STORAGE_DIR to .worktree.env.
set -euo pipefail

name="${1:-}"
if [[ -z "$name" || "$name" == *..* || "$name" == /* || ! "$name" =~ ^[A-Za-z0-9._/-]+$ ]]; then
  printf 'usage: worktree-new.sh <branch>\n' >&2
  exit 2
fi

root="$(git rev-parse --show-toplevel)"
cd "$root"
extra="$(($(git worktree list | wc -l) - 1))"
if [[ "$extra" -ge 3 ]]; then
  printf 'Already %s worktrees. Limit is 3 sessions per developer [estimate].\n' "$extra" >&2
  exit 1
fi

dest="$root/.worktrees/$name"
git worktree add -b "$name" "$dest"

if [[ -f "$root/.env" ]]; then
  cp "$root/.env" "$dest/.env"
fi

hash="$(printf '%s' "$name" | cksum | awk '{print $1}')"
port="$((20000 + hash % 10000))"
schema="wt_$(printf '%s' "$name" | tr '/.-' '___')"
mkdir -p "$dest/.local/storage"
cat > "$dest/.worktree.env" <<EOF
PORT=${port}
DB_SCHEMA=${schema}
REDIS_PREFIX=${schema}:
STORAGE_DIR=${dest}/.local/storage
EOF

if [[ -f "$dest/package.json" ]]; then
  if [[ -f "$dest/pnpm-lock.yaml" ]] && command -v pnpm >/dev/null 2>&1; then
    (cd "$dest" && pnpm install --prefer-offline --store-dir "${PNPM_STORE:-$root/.pnpm-store}")
  elif [[ -f "$dest/package-lock.json" ]] && command -v npm >/dev/null 2>&1; then
    (cd "$dest" && npm ci --cache "${NPM_CACHE:-$root/.npm-cache}" --prefer-offline)
  fi
fi

printf 'worktree %s port %s schema %s\n' "$dest" "$port" "$schema"
printf 'Sandbox mounts the repo root, not %s\n' "$dest"
