## What is in this PR?

<!-- The goal, and the steps taken to reach it. -->

## Changes in the codebase

<!-- The engineering side: what is added or changed, and any refactoring. -->

-

## Stack

<!-- Delete this section for a PR that is not part of a plan's stack (a hot fix, a small change). -->

Stack: <n> of <m>. Base: <branch> (#<PR below>), at <sha8>.
Tier: <P0 | P1 | P2>. Lane and owner: <lane>, <owner>. Can start after: <PRs, as in the plan's stack table>
Plan section: <the plan and its §N>
Above / below: <#PR above>, <#PR below>

## Before opening

<!-- Tick what you ran, and note any result that is not a plain pass. Commands: docs/TESTING.md. -->

- [ ] `yarn lint`, `yarn prettier`, `yarn typecheck` (root)
- [ ] The build this change could break (native build for `app/ios`, `app/android`, native modules or patches)
- [ ] Tests related to what changed, not the whole suite (`cd app && TZ=GMT yarn jest --findRelatedTests <files>`, or the changed tests under `bifold/packages/*`); a hot or quick fix: the minimal tests that prove it, with a control
- [ ] Every commit is signed and has a `Signed-off-by:` trailer (root `CLAUDE.md`, "Commit conventions")
- [ ] Docs, comments and environment-variable notes updated as needed; breaking changes noted in the commit messages

## Testing this PR

<!-- Steps a reviewer can follow to see it work. -->

- [ ]

## Additional information

<!-- Anything else useful for review: performance, design choices, follow-ups. -->
