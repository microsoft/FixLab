<p align="center">
  <img src="assets/fixlab-logo.svg" width="180" alt="FixLab logo">
</p>

<h1 align="center">FixLab</h1>

<p align="center">
  From a bug or small enhancement to a tested, evidence-backed pull request.
</p>

FixLab is a reusable engineering workflow for investigating, validating, and
repairing software defects. It combines repository-aware diagnosis, isolated
worktrees, focused tests, local application startup, Playwright browser
journeys, and review evidence in one visible workflow.

FixLab is designed for applications with a **React frontend and .NET backend**.
Application-specific commands, paths, environments, and browser journeys stay
in a small repository-owned profile, so FixLab remains product-neutral.

FixLab runs through **Agency Copilot** or directly through
**GitHub Copilot CLI**. It does not bundle or fork either runtime.

## Reusable test automation

The dashboard uses a light, chat-first workspace with a repository sidebar and
selectable conversations. Connections, run details, job history and usage stay
behind navigation; intake, review and testing options expand only when needed.
Opening a new conversation does not stop or change an existing job.

The dashboard separates the issue from optional review and testing guidance.
Supply existing repository test paths or upload up to five small UTF-8 test-case
documents, scripts, or synthetic fixtures. FixLab loads those inputs at the
relevant stage, inspects scripts before execution, and reuses equivalent tests
before generating missing coverage. Generated browser scripts stay temporary
unless permanent coverage is explicitly requested. Never submit credentials,
browser state, customer records, or other private data.

For Azure DevOps test specifications, optionally provide a Test Case ID/link or
Test Plans suite link in the testing section. The existing ADO sign-in reads
steps, expected results, shared steps and parameter data; select the relevant
cases before submitting. Reading specifications does not execute tests or
publish results. See [ADO test specifications](docs/commands.md#ado-test-specifications-optional).

The job view shows runtime-reported input, output, and cached-input tokens, plus
initial prompt bytes (not estimated tokens). Missing usage is displayed as
unavailable, not zero. Stage loading reduces initial context; actual total token
savings require comparing equivalent jobs and depend on runtime caching and
tool use.

Repository-owned `testing.runners` provide language-independent execution:

```shell
fixlab test --runner unit --test-file tests/example.test.js
fixlab test --runner unit --test-file tests/example.test.js --yes
fixlab run --review-file review.md --test-instructions-file scenarios.md --test-file tests/example.test.js -- "Validate this change"
```

The first command only plans; `--yes` runs the configured executable directly,
without an AI session, dependency installation, or shell expansion. Paths are
repository-relative. Existing profiles remain compatible. For a Python-only
repository, adapt [the pytest profile](examples/python-repository-profile.json)
and install Python/pytest through your repository's normal setup:

```shell
fixlab test --runner python --yes
```

Python-only profiles explicitly disable browser automation; browser gates are
skipped, never reported as passed. Runner exit codes determine the structured
result; framework-specific report parsing, mobile runners, CI merge gates, and
Microsoft 365 distribution are not part of this foundation.

## At a glance

| | |
| --- | --- |
| **Use cases** | Bug fixes, small enhancements, pull-request validation, and focused Playwright validation |
| **Primary scope** | React frontends with .NET backends |
| **Execution** | Local developer or registered runner machine |
| **Runtimes** | Agency Copilot or GitHub Copilot CLI |
| **Output** | Test results, logs, screenshots, blockers, risks, and a review-ready pull request |
| **Safety model** | Repository-owned configuration, isolated worktrees, human-controlled sensitive actions |

## Get started

### 1. Install a supported runtime

Agency is the default compatibility runtime:

```shell
agency --version
agency copilot
```

For direct mode, install and authenticate GitHub Copilot CLI, then use
`--runtime copilot` or set `FIXLAB_RUNTIME=copilot`.

### 2. Install and initialize FixLab

```shell
npm install --global github:MonaDevAI/FixLab
fixlab init
fixlab doctor
fixlab dashboard
```

On Windows, when Node/npm command resolution may be inconsistent, use the
plan-first bootstrap from a FixLab clone:

```powershell
pwsh -File scripts/install-fixlab.ps1 -Repository C:\path\to\application
pwsh -File scripts/install-fixlab.ps1 -Repository C:\path\to\application -Yes
```

The bootstrap discovers NVM for Windows, honors an exact repository Node pin,
tests a real npm operation, and invokes the selected `npm.cmd` by absolute
path. It never installs Node unless `-InstallNode` is also supplied.

`fixlab init` adds the repository profile, packaged prompt commands, and the
`fixlab-autofix` Visual Studio Code agent without overwriting existing files.
`fixlab dashboard` starts the local loopback dashboard and opens it in the
system browser.

FixLab is not yet published to the public npm registry or merged into the
official GitHub Copilot plugin marketplace. Until marketplace review is
complete, install it directly from this GitHub repository.

### 3. Start with validation-only mode

Validate an existing pull request without changing its source or updating the
pull request:

```shell
fixlab prepare
fixlab setup-playwright
fixlab authenticate
fixlab validate --pr 123
```

See the [installation guide](docs/installation.md),
[getting-started guide](docs/getting-started.md), and
[repository onboarding guide](docs/repository-onboarding.md) for complete
setup instructions.

## How it works

```text
Bug, enhancement, or pull request
              |
              v
      Repository profile
              |
              v
 Intake -> Diagnosis -> Isolation -> Fix or validation
              |
              v
 Tests -> Local applications -> Browser journey
              |
              v
 Evidence, risks, and pull-request outcome
```

Every required stage must pass or be explicitly recorded as skipped with a
visible risk. FixLab never reports a skipped or timed-out gate as successful.

## What FixLab provides

- **Repository-aware diagnosis** that reads project instructions, inspects the
  effective diff, and focuses on relevant symbols and tests.
- **Isolated execution** using a dedicated Git worktree, owned ports, logs, and
  child processes.
- **Focused validation** through repository-defined lint, test, type-check,
  build, API, and browser commands.
- **Early draft pull requests** that become visible after focused regression
  checks while independent builds and browser validation continue.
- **Playwright evidence** including measurable assertions, screenshots,
  traces, failures, and explicit data-source behavior.
- **Resumable workflows** for authentication, genuine blockers, manual
  validation, and focused follow-up instructions.
- **Pull-request readiness** based on completed gates, effective-diff review,
  remaining risks, and preserved evidence.

FixLab supports three primary modes:

| Mode | Purpose |
| --- | --- |
| **Fix and validate** | Diagnose a defect or small enhancement, make the smallest safe change, and run required validation |
| **Validate only** | Verify an existing change or pull request without modifying source |
| **Playwright validation only** | Run the shortest browser-focused path and preserve browser evidence |

Example requests:

- "Validate pull request 123 without changing it."
- "Reproduce this frontend defect and capture evidence."
- "Find the smallest safe fix and run the affected tests."
- "Start the React and .NET applications and test this browser journey."
- "Prepare a pull request with the validation evidence."

## Safe by design

- Application-specific behavior remains in the application repository.
- Local services bind to `127.0.0.1`.
- Playwright runs on the developer or runner machine, not a shared FixLab
  server.
- Only FixLab-owned processes and artifact directories may be stopped or
  removed.
- Credentials, browser state, private endpoints, and customer data are never
  stored in source, prompts, logs, or durable caches.
- Authentication, unsafe-data access, deployment, and pull-request publication
  remain human-controlled.

Read the complete [security model](docs/security.md).

## Current availability

The current GitHub release is **v0.6.1**. It includes:

- The dependency-free FixLab CLI.
- An Agent Plugins 1.0 package for GitHub Copilot CLI.
- An Agency-compatible agent.
- A single-user local dashboard.
- Repository onboarding templates and React/.NET examples.
- Manual and Azure DevOps work-item intake.
- Focused validation, browser evidence, queueing, metrics, and recovery.

The dashboard is local and bound to `127.0.0.1`. FixLab does not currently
provide a hosted multi-user broker, shared dashboard, or managed runner
service. Detailed queue, intake, caching, metrics, authentication, runtime, and
evidence behavior is documented in
[Architecture](docs/architecture.md) and
[Getting started](docs/getting-started.md).

## Develop FixLab

Install reproducibly and run the repository completion gate:

```shell
./scripts/setup.sh
npm run validate
```

On Windows:

```powershell
pwsh -File scripts/setup.ps1
npm run validate
```

Run the plugin from this checkout:

```shell
agency copilot --plugin-dir . --agent fixlab:fixlab
copilot --plugin-dir . --agent fixlab:fixlab
```

## Documentation

| Guide | Purpose |
| --- | --- |
| [Installation](docs/installation.md) | Runtime prerequisites, installation, updates, and uninstall |
| [Troubleshooting](docs/troubleshooting.md) | CLI, package manager, private feed, Playwright, and runtime errors |
| [Getting started](docs/getting-started.md) | First validation workflow and dashboard use |
| [Architecture](docs/architecture.md) | Dashboard, queue, runtime, cache, metrics, runner, and evidence design |
| [Repository onboarding](docs/repository-onboarding.md) | Adopt FixLab in a React/.NET repository |
| [Security](docs/security.md) | Identity, secrets, process isolation, and data safety |
| [Team rollout](docs/team-rollout.md) | Recommended adoption stages |
| [Commands](docs/commands.md) | Packaged FixLab prompt-command workflow |
| [Releasing](docs/releasing.md) | GitHub release, marketplace, and npm publishing |
| [AI-readiness engineering](docs/ai-readiness.md) | Repository evaluation and maintenance loop |

Versioned behavior contracts are in
[`specs/v1`](specs/v1), and a generic repository profile is available at
[`templates/repository-profile.json`](templates/repository-profile.json).

---

<p align="center">
  Copyright &copy; 2026 FixLab Contributors. All rights reserved.<br>
  Released under the <a href="LICENSE">MIT License</a>.
</p>
