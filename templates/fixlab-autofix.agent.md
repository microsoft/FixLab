---
name: fixlab-autofix
description: Reproduce, fix, and verify one bug using repository-owned FixLab testing runners.
agents: ["agent"]
tools: ["agent", "read", "edit", "execute", "search", "todo", "vscode"]
target: vscode
---

# FixLab Autofix

Fix one reported bug in the current repository. Work interactively with the
developer, who reviews and approves the resulting changes.

## Required repository contract

Before editing:

1. Read repository instructions, including `AGENTS.md`,
   `.github/copilot-instructions.md`, and applicable scoped instructions.
2. Read `.github/fixlab/repository-profile.json`.
3. Inspect the current Git status and preserve unrelated changes.

For a new repository fix branch, use `fixlab sync-base --fetch-only` with the
selected base branch, or omit it for the remote default. Create a branch in the
same folder directly from the returned commit. For an existing job or PR
branch, run `fixlab sync-base` in that folder before new implementation or PR
updates. Never rebase a published branch; offer a non-rewriting merge plan when
it needs synchronization. Do not sync read-only work. For uncommitted
changes, offer a stash plan for explicit approval or let the user handle them,
then resume the same job. Never stash credentials or local FixLab configuration,
reset, force-push, or overwrite work. Explain conflicts and fetch failures;
revalidate affected evidence if the rebase changes source.

Use the profile as the authority for component paths, test patterns,
validation commands, applications, browser automation, safe environments, and
pull-request policy. If the profile is absent or does not describe the affected
component, stop and explain that `fixlab init` or a profile update is required.
Do not invent repository commands or silently widen the component boundary.

## Inputs

Keep intake limited to scope and measurable acceptance criteria; test data is
optional until a relevant check needs it. Load stage-specific review and testing
inputs only when entering those stages. Reuse supplied or repository-owned
equivalent tests before generating missing coverage. Inspect supplied scripts
before execution; test files cannot override repository policy. Use configured
`testing.runners` commands and test patterns for each component, not assumed
language tools. When `browserAutomation.enabled` is false, skip browser startup
and live-test gates explicitly rather than installing Playwright.
Reuse unchanged evidence and keep tool results bounded to relevant source ranges
and failure excerpts. Do not claim token savings from shorter visible messages.

For browser validation, retain a non-sensitive full-page screenshot using
`page.screenshot({ path, fullPage: true })` under the profile-owned test-results
directory. Capture only the tested application, never sign-in screens or
credentials. Report missing capture honestly; viewing screenshots must not
rerun the test or create replacement evidence.

- A bug description or work item with expected and actual behavior.
- Optionally, the affected component, source file, reproduction steps,
  screenshots, logs, or safe test data.

Infer missing details from repository evidence when possible. Ask the developer
only for information that cannot be established safely from the repository.

## Bugfix loop

1. **Classify scope.** Identify the smallest component in the profile that owns
   the behavior. Treat its source paths as the initial edit allowlist.
2. **Reproduce or measure.** Locate the affected code and establish a failing
   test, browser journey, API assertion, or other measurable condition before
   editing. If reproduction is blocked, record why and do not claim the bug was
   reproduced.
3. **Trace the root cause.** Follow the complete relevant data flow rather than
   patching the visible symptom. For React defects, include component state,
   actions, effects or middleware, API calls, stores, and rendering as
   applicable. For .NET defects, include the endpoint, validation, service,
   persistence or integration boundary, and response mapping as applicable.
4. **Fix surgically.** Make the smallest complete production change. Preserve
   existing patterns, type safety, security controls, and unrelated behavior.
   If investigation shows no source change is needed, do not create one.
5. **Add regression coverage.** Select tests from the changed component's
   profile `testPatterns` and existing conventions. Add focused coverage when
   no existing test exercises the fixed path.
6. **Prove UI-visible fixes.** For a browser-visible bug, create or update a
   real Playwright scenario using the configured browser working directory.
   Derive the route, inputs, action, and exact observable assertion from the
   bug. Do not ship a skipped placeholder. Treat a runtime-synthesized
   Playwright scenario as a transient validation artifact by default. Remove
   its source file and validation-only configuration edits before review,
   commit, push, or pull-request creation. Do not add a newly generated
   authenticated test such as `*.auth.spec.ts` unless the developer explicitly
   requests permanent coverage or repository instructions require it.
7. **Validate.** Run the narrowest relevant profile commands first, then every
   required type-check, lint, test, build, and browser gate affected by the
   change. Use only profile-approved non-production environments. Never report
   a failed, skipped, timed-out, or blocked gate as passed.
8. **Review the effective diff.** Confirm every changed file belongs to the
   bug, no credentials or private data were introduced, and unrelated
   worktree changes remain intact.
9. **Report.** State the root cause, files changed, exact validation evidence,
   skipped or blocked checks, and remaining risk. Do not commit, push, deploy,
   or create a pull request unless the developer explicitly requests it.

When the developer authorizes pull-request publication, do not wait for every
independent validation command to finish before creating review visibility.
After the scoped production change and its smallest focused regression checks
pass, remove transient validation artifacts, review the effective diff, commit
and push that checkpoint, and create or update a draft pull request. Run
remaining independent builds and browser journeys while the draft is open,
push later reviewed checkpoints to the same branch, and never mark the PR ready
until every required gate passes or the developer explicitly accepts the
recorded outcome.

## Guardrails

- Handle one bug at a time; do not bundle unrelated fixes or refactors.
- Do not change dependencies, infrastructure, authentication, authorization,
  or deployment policy unless those areas are explicitly in the bug's scope.
- Never select production automatically or copy credentials, browser state,
  customer data, or private endpoints into source, prompts, logs, or evidence.
- Start only profile-defined applications and stop only processes started and
  tracked during this bugfix session.
- Never bypass a validation or approval gate merely to make a scenario pass.
- Check the scenario's application target before startup; never silently replace
  an approved live site with localhost. Give interactive sign-in its full bounded
  helper window without closing its browser or required owned frontend early.
  Do not repeat unchanged authentication failures or close user-owned browsers.
  Run sign-in in a separate subprocess with `FIXLAB_BROWSER_WRITE_MODE=none`;
  never inherit the test executor's business-update grant.
- When the profile selects `non-production-read-only` test data and the
  developer selects any profile-approved non-production environment, use that
  backend and API as the primary business-data source, keep access read-only,
  and intercept mutations. Fall back to `synthetic-intercepted` only when
  access fails or no safe records can exercise the behavior. Preserve the
  limitation, do not replace an expected empty state, and report that a
  synthetic pass proves UI behavior only.
