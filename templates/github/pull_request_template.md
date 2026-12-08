<!-- specs-driven-kit:managed -->

## Change

- Id: `<id>`
- Plan: `specs-driven/changes/<id>/`
- Label `plan-approved` from an owner, or a code-owner review

## Checklist

- [ ] Plan was approved before code, or the diff is one sentence and needs no plan
- [ ] The diff only touches files listed in the design
- [ ] `sdk check` is OK
- [ ] `<TEST_CMD>` is green

The reviewer must be able to predict the diff from the plan. If not, close the PR and fix the plan.
