#!/usr/bin/env bash
# L4: 1 task = 1 worktree = 1 branch = 1 session. Refuses a new worktree once this clone has
# `limits.sessions` (default 3 [estimate]) task worktrees in .worktrees/. Claude Code worktrees are managed separately.
# The guard also blocks agent edits past the limit.
# Copies .env files, shares the package cache, and writes per-worktree PORT, DB_SCHEMA,
# REDIS_PREFIX, CACHE_DIR, STORAGE_DIR, and BROWSER_PROFILE_DIR to .worktree.env.
set -euo pipefail

name="${1:-}"
if [[ -z "$name" || "$name" == *..* || "$name" == /* || ! "$name" =~ ^[A-Za-z0-9._/-]+$ ]]; then
  printf 'usage: worktree-new.sh <branch>\n' >&2
  exit 2
fi
started="$(date +%s)"

# Always the main checkout, also when run from inside a task worktree.
root=""
linked=0
while IFS= read -r -d '' row; do
  case "$row" in
    'worktree '*)
      if [[ -z "$root" ]]; then
        root="${row#worktree }"
      elif [[ "${row#worktree }" == "$root/.worktrees/"* ]]; then
        linked=$((linked + 1))
      fi
      ;;
  esac
done < <(git worktree list --porcelain -z)
[[ -n "$root" ]] || root="$(git rev-parse --show-toplevel)"
cd "$root"

limit="$(awk '/^limits:/ { f = 1; next } f && /^[^ ]/ { f = 0 } f && /^  sessions:/ { gsub(/[^0-9]/, "", $2); print $2; exit }' specs-driven/config.yaml 2>/dev/null || true)"
[[ "$limit" =~ ^[1-9][0-9]*$ ]] || limit=3
if [[ "$linked" -ge "$limit" ]]; then
  printf 'Already %s task worktrees in this clone. Limit is %s per dev (limits.sessions in specs-driven/config.yaml).\n' "$linked" "$limit" >&2
  git worktree list >&2
  printf 'Fix: finish one and run bash scripts/worktree-prune.sh <name>\n' >&2
  exit 1
fi

dest="$root/.worktrees/$name"
if git show-ref --verify --quiet "refs/heads/$name"; then
  # A leftover branch (failed install, squash-merged and kept): reuse it instead of failing.
  git worktree add "$dest" "$name" >&2
else
  git worktree add -b "$name" "$dest" >&2
fi

shopt -s nullglob
for envfile in "$root"/.env "$root"/.env.local "$root"/.env.*.local; do
  [[ -f "$envfile" ]] || continue
  if [[ ! -f "$dest/$(basename "$envfile")" ]]; then
    cp "$envfile" "$dest/$(basename "$envfile")"
  fi
done
shopt -u nullglob
if [[ -f "$root/.env.example" && ! -f "$dest/.env.example" ]]; then
  cp "$root/.env.example" "$dest/.env.example"
fi

hash="$(printf '%s' "$name" | cksum | awk '{print $1}')"
port="$((20000 + hash % 10000))"
schema="wt_$(printf '%s' "$name" | tr '/.-' '___')"
mkdir -p "$dest/.local/storage" "$dest/.local/browser-profile" "$dest/.local/cache"
cat > "$dest/.worktree.env" <<ENV
PORT=${port}
DB_SCHEMA=${schema}
REDIS_PREFIX=${schema}:
QUEUE_PREFIX=${schema}:
CACHE_DIR=${dest}/.local/cache
BROWSER_PROFILE_DIR=${dest}/.local/browser-profile
STORAGE_DIR=${dest}/.local/storage
ENV

# Shared package cache: installs reuse what the main checkout already downloaded.
if [[ -f "$dest/package.json" ]]; then
  if [[ -f "$dest/pnpm-lock.yaml" ]] && command -v pnpm >/dev/null 2>&1; then
    (cd "$dest" && pnpm install --prefer-offline --store-dir "${PNPM_STORE:-$root/.pnpm-store}") >&2
  elif [[ -f "$dest/package-lock.json" ]] && command -v npm >/dev/null 2>&1; then
    (cd "$dest" && npm ci --cache "${NPM_CACHE:-$root/.npm-cache}" --prefer-offline) >&2
  fi
fi

took="$(($(date +%s) - started))"
printf 'worktree %s port %s schema %s (%ss)\n' "$dest" "$port" "$schema" "$took"
if [[ "$took" -gt 120 ]]; then
  printf 'warn: setup took %ss; the Level-Up L4 target is under 2 min. Cache dependencies or trim the setup.\n' "$took" >&2
fi
printf 'Open a new agent session in %s (one task per session).\n' "$dest"
