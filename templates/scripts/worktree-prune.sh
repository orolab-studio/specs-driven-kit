#!/usr/bin/env bash
# Xoá worktree sau khi branch đã merge. branch -d từ chối nếu chưa merge.
set -euo pipefail

name="${1:-}"
if [[ -z "$name" || "$name" == *..* || "$name" == /* ]]; then
  printf 'usage: worktree-prune.sh <branch>\n' >&2
  exit 2
fi

root="$(git rev-parse --show-toplevel)"
dest="$root/.worktrees/$name"
rm -rf "$dest/.local" "$dest/.worktree.env" "$dest/.env"
git -C "$root" worktree remove "$dest"
git -C "$root" branch -d "$name"
printf 'pruned %s\n' "$name"
