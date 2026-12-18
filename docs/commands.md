# FixLab commands

`fixlab init` installs these prompt files under `.github/prompts` without
overwriting repository-owned versions.

| Command | Purpose | Completion gate |
|---|---|---|
| `/fixlab.bugfix` | Run the full VS Code reproduce, repair, and verification loop for one bug | The root cause is fixed and every affected gate has explicit evidence |
| `/fixlab.intake` | Capture the defect, expected behavior, scope, and safe data | The request is measurable and missing inputs are explicit |
| `/fixlab.diagnose` | Trace the affected code and establish the root cause | The cause is supported by repository evidence |
| `/fixlab.reproduce` | Create or run the smallest failing check | The original symptom is reproduced or a blocker is recorded |
| `/fixlab.fix` | Implement the smallest complete correction | Only required production and test files are changed |
| `/fixlab.validate` | Run focused tests, lint, type-check, and builds | Every required check passes or is explicitly skipped with risk |
| `/fixlab.live-test` | Start owned applications and run the browser journey | The running application proves the expected behavior |
| `/fixlab.pr` | Prepare the evidence-backed pull-request outcome | The PR contains the exact change, evidence, and remaining risks |

The commands read `.github/fixlab/repository-profile.json` and repository
instructions before acting. They never replace repository-owned commands,
environment controls, or approval requirements.

## Visual Studio Code bugfix agent

`fixlab init` also installs `.github/agents/fixlab-autofix.agent.md`. Open the
onboarded repository in Visual Studio Code, open Copilot Chat, select
`fixlab-autofix` from the agent picker, and provide one bug description. You
can also run `/fixlab.bugfix` to start the same focused workflow.

The agent provides a reusable bugfix workflow: it reads the target
repository's profile instead of hard-coding product components. It classifies the
smallest allowed component, reproduces the defect, traces React or .NET data
flow, makes a surgical fix, adds focused regression coverage, runs configured
validation, and reports evidence for developer review.

## Repository testing runners

```shell
fixlab test [repository] --runner <id> [--test-file <relative-path>] [--yes]
fixlab run [repository] --review-file review.md --test-instructions-file scenarios.md --test-file tests/example.test.js -- "Validate the change"
```

`fixlab test` plans by default. After inspecting the configured command and
scripts, use `--yes` to execute without an AI session, dependency installation,
or shell expansion. `--test-file` is repeatable up to five files and appends
repository-relative selections to the runner arguments. A selected runner must
exist in the profile's `testing.runners`; configure an executable, argument array,
working directory, framework, and discovery patterns. Results include runner
identity, exit code, timing, and passed/failed/timed-out status. Missing
executables and nonzero exits fail explicitly.

`fixlab run` also accepts `--runner <id>`. Review and testing instruction files
are loaded at their relevant stages instead of being embedded in intake.
Instruction files are limited to 4,000 characters; scripts and fixtures to
64 KiB each. All paths must remain inside the repository after resolving links.
Use only non-sensitive inputs and synthetic fixtures.

For Python-only repositories, adapt
[the pytest example](../examples/python-repository-profile.json), install the
repository's normal Python/pytest dependencies, and run
`fixlab test --runner python --yes`. Explicitly disabled browser automation
does not require React, .NET, frontend startup, or Playwright. Existing profiles
without `testing.runners` retain their current workflow.

## ADO test specifications (optional)

In the dashboard, expand **Test instructions and reusable files** and enter an
**ADO test-case ID or test-suite link**. Use **Read ADO test cases** to preview
the case titles and deselect unrelated cases. If a source is provided but has
not been read, submitting the job reads it first; a failed read blocks
submission rather than silently omitting the specification. **Clear ADO cases**
removes the optional source.

Supported sources are numeric Test Case IDs using the profile's existing ADO
organization/project, work-item links, and `_testPlans/define` or
`_testPlans/execute` links containing both `planId` and `suiteId`. Both
`https://dev.azure.com/{organization}/{project}/...` and
`https://{organization}.visualstudio.com/{project}/...` are supported.
Whole-plan links without a suite are not supported. **Include child suites**
is enabled by default; disable it for only directly assigned cases.

The existing Azure CLI authentication is reused, subject to your ADO test and
work-item read permissions. No PAT, separate connector installation, or AI
session is needed to read specifications. Imports preserve step actions,
expected results, shared steps, inline parameters and referenced Shared
Parameter data. Shared parameter definitions are included once, only when
needed by selected cases. A suite's name never changes the job's execution
environment or grants business-write permission.

Imports are limited to 20 unique cases and one combined 64 KiB Markdown test
file. The combined file counts toward the five supplied-file/reference limit.
Pagination is bounded to ten pages; shared-step nesting is bounded to three
references, with at most 20 shared-step and 20 shared-parameter definitions and
500 expanded steps. Large suites require a smaller child suite or individual
case; data is never silently truncated. Unsupported or inaccessible references
fail explicitly. Cases without structured steps display a warning.

Only selected specifications are attached as private testing-stage input, not
bug intake or durable job history/cache. Resubmit private inputs after a
dashboard restart. Reading cases never runs tests, downloads attachments,
changes a case, or publishes execution results to Azure Test Plans.

## Local frontend or live application

In **Run options**, choose **Application to test** separately from the backend
validation environment. Selecting a configured live site switches to
**Playwright validation only**. With automatic selection, supplied testing
material naming exactly one approved live origin selects that site; multiple
matches require an explicit choice. FixLab must not substitute localhost for a
different site required by a scenario.

Repositories declare optional targets alongside browser authentication:

```json
{
  "targets": {
    "hosted-dev": {
      "environment": "dev",
      "url": "https://app.dev.example.test",
      "statusPaths": [".auth/dev/hosted-dev/state.json"]
    }
  }
}
```

Place this under `browserAutomation`. The environment must be approved by the
profile. Each target needs its own authentication paths beneath the browser
working directory, separate from local and other target state. The repository
helper must honor `FIXLAB_BROWSER_TARGET` and `FIXLAB_TARGET_ENVIRONMENT` for
both sign-in and testing; declaring a target does not rewrite existing helpers.

Live-site runs use the deployed application without local startup and cannot
prove unpublished changes. Source and configuration remain read-only.
**Settings & usage → Live-test access** saves each DEV/SIT/UAT live UI address,
read-only or update access, and approved HTTPS API bases. Unused environments
may remain blank. Updates require explicit API bases and allow only POST, PUT
and PATCH; production and deletion remain blocked. Saved access applies to
future runs and retries without another permission prompt. Reload before
overwriting settings changed elsewhere; saves wait until testing/sign-in ends.

Settings are stored under `browserAutomation.dataSafety.browserWrites`, keyed
by `dev`, `sit` or `uat`, with `enabled`, `baseUrls` and `methods`. Repository
helpers must honor `FIXLAB_BROWSER_WRITE_MODE=approved-write` and validate
those bases against the actual selected environment's configured APIs.
Declaring settings alone does not retrofit a repository's request guard.
Older helpers must stay read-only rather than silently accepting a new grant.

**Connections** signs in to
the selected target. Missing state requires interactive sign-in before proof
or tests, with the helper's full bounded waiting window. A timeout is still a
blocker, not a pass. Changing the application target when retrying invalidates
earlier browser evidence. Change **Application to test** before resuming, or
send a standalone command such as `use dev` to a blocked live-test job when
exactly one approved live target exists for that environment. No environment
is inferred from arbitrary comments or test data.

## MCP server

FixLab ships a repository-local, read-only MCP server:

```shell
fixlab-mcp
```

The `.vscode/mcp.json` configuration starts it over standard input/output. It
exposes tools to summarize FixLab profile readiness and discover repository
validation commands. The server does not execute validation, modify files,
read credentials, or make network requests.

## Local dashboard command

```text
fixlab dashboard [repository] [--port <number>] [--no-open] [--state-namespace <id>]
```

The command starts the packaged local UI on `127.0.0.1:4317` by default and
opens the system browser unless `--no-open` is supplied. It does not run during
installation or `fixlab init`. The UI starts one selected-runtime job at a time
and displays the intake, diagnosis, reproduce, fix, review, local-stack,
live-test, and pull-request stages with polled logs.

Use `--state-namespace test-automatation` when evaluating a side-by-side build.
It isolates history, metrics and cache under
`.git/fixlab/namespaces/test-automatation` without reading or rewriting the
default build's records. Namespaces accept lowercase identifiers only.
This isolates dashboard state, not repository execution or business access;
never run competing jobs in the same checkout.

The user supplies only the bug or required enhancement. The agent loads
validation context from the repository profile and autonomously owns contract
generation, diagnosis or affected-surface inspection, the smallest required
change, effective-diff review, focused local validation, profile-defined
application startup and live testing, evidence, and the gated pull-request
outcome. It never hardcodes environment choices. Human interaction is reserved
for authentication, unsafe-data approval, deployment or pull-request approval,
and genuine blockers.

Manual entry is the default intake path. The dashboard can also load a full
Azure DevOps work-item URL or use a numeric ID with this optional profile
section:

```json
{
  "azureDevOps": {
    "organization": "your-organization",
    "project": "your-project"
  }
}
```

Azure DevOps loading uses the local developer's authenticated Azure CLI
identity and never exposes or stores the bearer token. It loads safe work-item
text and metadata without downloading private attachments. Both intake paths
can add up to five validated PNG/JPEG/WebP screenshots (2 MiB each, 8 MiB
total). Generated files remain outside tracked source, are sent to the agent
only as local paths, and are excluded from the durable metadata cache.

Within one job/session, the prompt requires profile/instruction-first reading,
git status and effective-diff inspection, task-relevant symbol searches, and
focused risk-scaled validation. It avoids unchanged-file rereads, repeated
diagnosis, dependency reinstalls, and unjustified broad checks. Stage summaries
are concise and the dashboard raw-log view is bounded. Git repositories use a
metadata-only cache under `.git/fixlab`, keyed by repository identity, `HEAD`,
and profile hash. It reuses only sanitized profile shape, prior result, and
stage summaries, with 20-entry and 64-KiB limits. It is not a repository scan
or source cache. `HEAD` or profile changes miss automatically, instruction
changes require rereading, and non-Git repositories skip durable reuse.
