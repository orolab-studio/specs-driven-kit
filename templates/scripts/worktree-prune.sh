#!/usr/bin/env bash
# Remove the worktree after the branch is merged. branch -d refuses an unmerged branch.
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
