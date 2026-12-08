---
name: parallel-batch
description: Run up to three approved tasks at once, each in its own module. Use when the specs are already approved. Do not start a task that shares files with another open worktree.
---
<!-- specs-driven-kit:managed -->

# parallel-batch

1. Pick tasks in different modules. Each plan must already have the `plan-approved` label.
2. One worktree, one branch, one session. At most 3 worktrees for this git user.
3. If a change leaves the plan, stop that session and report it.
4. Open each PR as a draft. Review the batch together.
