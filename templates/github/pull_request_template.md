<!-- specs-driven-kit:managed -->

## Reference / Ticket

<!-- Required. Link or ID of the ticket this PR resolves, for example #123, ABC-456, or a full URL. Write `none` and why only for a one-sentence diff with no ticket. -->

- Ticket: <!-- #123, ABC-456, or https://... -->

## Backlog link

<!-- What this PR implements: the plan under Change below, the spec it changes, and the backlog item if your team keeps one. Delete lines that do not apply. -->

- Spec: `specs-driven/specs/<capability>/spec.md`
- Backlog item: <!-- link to the backlog, roadmap, or epic entry -->

## Change

- Id: `<id>`
- Plan: `specs-driven/changes/<id>/`
- Label `plan-approved` from an owner, or a code-owner review

## Screenshots / recordings (if any)

<!-- Optional. For UI changes, add before and after screenshots or a short recording. Leave empty or delete this section if there is no UI change. -->

| Before | After |
| ------ | ----- |
|        |       |

## Evidence artifacts (if any)

<!-- Optional. Link what proves the change works: test reports, logs, CI run links, coverage, Playwright traces, preview URLs. List each `AC-` id with the test that covers it. Leave empty or delete this section if there is nothing beyond CI. -->

## Checklist

- [ ] Reference / Ticket is filled in
- [ ] Plan was approved before code, or the diff is one sentence and needs no plan
- [ ] The diff only touches files listed in the design
- [ ] `sdk check` is OK
- [ ] `<TEST_CMD>` is green

The reviewer must be able to predict the diff from the plan. If not, close the PR and fix the plan.
