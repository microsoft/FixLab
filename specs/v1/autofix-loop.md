# FixLab autofix loop specification v1

## Status

Version 1 is the active contract for repository-installed FixLab bugfix agents.
Changes to required behavior are reviewed through pull requests and recorded in
the changelog.

## Inputs

An autofix run MUST receive one defect with expected and actual behavior. It
MAY receive an affected component, source file, work-item link, reproduction
steps, screenshots, logs, and approved non-production test data.

The run MUST load repository instructions and
`.github/fixlab/repository-profile.json` before editing. The profile defines
component boundaries, commands, applications, browser tooling, environments,
and pull-request policy.

## Required behavior

1. The run MUST classify the smallest affected component and preserve unrelated
   worktree changes.
2. It MUST reproduce the defect or record a measurable blocker before editing.
3. It MUST trace the relevant React or .NET data flow to a supported root cause.
4. It MUST make the smallest complete correction and MUST NOT create a source
   change when evidence shows none is required.
5. It MUST add or select focused regression coverage for the changed behavior.
6. A UI-visible correction MUST include an executable Playwright journey unless
   authentication, safe data, or environment access is explicitly blocked.
7. It MUST run every profile-defined gate affected by the change.
8. It MUST report passed, failed, skipped, timed-out, and blocked checks
   separately.
9. When pull-request publication is authorized, it MAY create or update a draft
   pull request after the scoped change and smallest focused regression checks
   pass, while independent required validation continues. It MUST reuse the
   same branch and draft, keep pending or failed gates visible, and MUST NOT
   mark the pull request ready or the PR stage passed before required local
   validation and approval gates reach an accepted terminal outcome.
10. It MUST then publish the authorized pull request by clearing draft status
    and verify the provider reports `isDraft=false` before reporting the PR
    stage passed. It MUST NOT wait for remote PR CI or build completion before
    publication, because publication may trigger those checks. Pending remote
    checks MUST remain reported as pending; review and merge policies still
    apply. Failed publication or state verification MUST block or fail the PR
    stage.

## Safety

The run MUST NOT select production automatically, bypass authentication or
review controls, expose credentials or private data, terminate unrelated
processes, or broaden the change to unrelated components. Commit, push,
deployment, and pull-request publication require the permissions and approval
defined by the repository profile.

For an unambiguous new default-mode dashboard job, prepare the branch in the
existing checkout from the fetched selected base, or the remote default when
none is selected, without an unnecessary per-job review. If the branch intent
is ambiguous, require a decision instead of guessing whether the request
targets an existing PR. Preserve untracked local FixLab configuration. Block on other
uncommitted changes, an active Git operation, or active local testing or
authentication resources. Offer a reviewed stash plan or manual handling; never
stash automatically. A different current branch or commits outside the fetched
base require manual handling rather than silently treating them as a new task
or an existing PR; reviewing new-branch intent does not override those checks.
Never overwrite an existing or published job branch. Resumed or explicitly
reviewed work retains its existing branch and review workflow.
