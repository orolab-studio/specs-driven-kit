#!/usr/bin/env bash
# 1 task = 1 worktree = 1 branch. At most 3 worktrees for the current git user.email [estimate].
# Copy .env when it exists, and .env.example when the worktree does not already have it.
# Write PORT, DB_SCHEMA, REDIS_PREFIX, BROWSER_PROFILE_DIR, STORAGE_DIR, and GIT_USER to .worktree.env.
set -euo pipefail

name="${1:-}"
if [[ -z "$name" || "$name" == *..* || "$name" == /* || ! "$name" =~ ^[A-Za-z0-9._/-]+$ ]]; then
  printf 'usage: worktree-new.sh <branch>\n' >&2
  exit 2
fi

root="$(git rev-parse --show-toplevel)"
cd "$root"
email="$(git config --get user.email || true)"
if [[ -z "$email" ]]; then
  printf 'Set git user.email. The worktree limit is per developer.\n' >&2
  exit 1
fi
mine=0
for envfile in "$root"/.worktrees/*/.worktree.env; do
  [[ -f "$envfile" ]] || continue
  if grep -Fx -q -- "GIT_USER=${email}" "$envfile"; then
    mine="$((mine + 1))"
  fi
done
if [[ "$mine" -ge 3 ]]; then
  printf 'Already %s worktrees for %s. Limit is 3 per developer [estimate].\n' "$mine" "$email" >&2
  exit 1
fi

dest="$root/.worktrees/$name"
if git show-ref --verify --quiet "refs/heads/$name"; then
  # A leftover branch (failed install, squash-merged and kept): reuse it instead of failing.
  git worktree add "$dest" "$name"
else
  git worktree add -b "$name" "$dest"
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
mkdir -p "$dest/.local/storage" "$dest/.local/browser-profile"
cat > "$dest/.worktree.env" <<EOF
PORT=${port}
DB_SCHEMA=${schema}
REDIS_PREFIX=${schema}:
BROWSER_PROFILE_DIR=${dest}/.local/browser-profile
STORAGE_DIR=${dest}/.local/storage
GIT_USER=${email}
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
