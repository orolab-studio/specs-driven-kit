---
name: hotfix
description: Land a minimal production fix on a hotfix branch. Use when the change cannot wait for a full spec. Do not skip CI or the guard.
---
<!-- specs-driven-kit:managed -->

# hotfix

1. Branch `hotfix/<id>`. Change only the broken path.
2. Open the PR with the label `hotfix`. CI and the guard still run. One reviewer.
3. Open a follow-up spec PR the same day and link it from the hotfix.
