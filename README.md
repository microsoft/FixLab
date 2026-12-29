<p align="center">
  <img src="assets/fixlab-logo.svg" width="180" alt="FixLab logo">
</p>

<h1 align="center">FixLab</h1>

<p align="center">
  From a bug or small enhancement to a tested, evidence-backed pull request.
</p>

FixLab investigates, fixes, and validates defects and small enhancements in
**React + .NET applications**. It combines protected checkouts, focused tests,
Playwright journeys, and review evidence in a local, chat-first dashboard.
Repository-owned profiles keep application-specific setup outside the product.

Run it through **Agency Copilot** or **GitHub Copilot CLI**; FixLab does not
bundle or fork either runtime. Browser tests run on the developer or runner
machine, not a shared FixLab server.

## Reusable test automation

Keep the issue, review guidance, and testing material separate. Reference
existing tests or upload up to five small UTF-8 test-case documents, scripts,
or synthetic fixtures. FixLab loads them at the relevant stage, inspects
scripts before execution, and reuses equivalent tests before generating
temporary coverage. Permanent browser coverage requires an explicit request.
Never supply credentials, browser state, customer records, or private data.

Optionally import [Azure DevOps test specifications](docs/commands.md#ado-test-specifications-optional)
from Test Cases or Test Plans suites using your existing ADO sign-in. Select
the cases to attach; importing does not run tests or publish results.

The dashboard reports actual runtime token usage and initial prompt bytes.
Missing usage is unavailable, not zero. Stage loading reduces initial context,
but total token savings depend on caching and tool use, not prompt size alone.

Open **Jobs** to select a job and view its recorded analysis, changes, and
available work-item and pull-request links. On request, download a Word job
report or technical-specification draft, or an Excel test-case draft. These
documents use recorded evidence only; missing details require human review.
The available log is bounded and historical logs may no longer be retained.

**Settings & usage** can discover local browser and API application candidates
without running them. Suggestions fill empty fields only and must be reviewed
and saved explicitly. API-only settings can be saved, but API-only live
execution remains blocked in this version.

Repository-defined `testing.runners` support language-independent execution:

```shell
fixlab test --runner unit --test-file tests/example.test.js
fixlab test --runner unit --test-file tests/example.test.js --yes
```

The first command plans; `--yes` runs directly without an AI session,
dependency installation, or shell expansion. Paths are repository-relative.
See the [Python/pytest profile](examples/python-repository-profile.json) for
non-browser projects; browser gates are explicitly skipped, not passed.
Mobile runners and framework-specific report parsing are not included.

## Get started

### 1. Install a supported runtime

Install and authenticate Agency (the default):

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

On Windows, a plan-first bootstrap is also available from a FixLab clone:

```powershell
pwsh -File scripts/install-fixlab.ps1 -Repository C:\path\to\application
pwsh -File scripts/install-fixlab.ps1 -Repository C:\path\to\application -Yes
```

The bootstrap checks Node/npm and honors repository Node pins; installing
Node requires `-InstallNode`. `fixlab init` adds the profile, prompt commands,
and Visual Studio Code agent without overwriting existing files.
`fixlab dashboard` opens the local loopback dashboard.

FixLab is not yet published to the public npm registry or merged into the
official GitHub Copilot plugin marketplace; install directly from GitHub.

### 3. Start with validation-only mode

Validate an existing pull request without changing its source or updating the
pull request:

```shell
fixlab prepare
fixlab setup-playwright
fixlab authenticate
fixlab validate --pr 123
```

For complete setup, see [Installation](docs/installation.md),
[Getting started](docs/getting-started.md), and
[Repository onboarding](docs/repository-onboarding.md).

## How it works

**Intake -> Diagnosis -> Isolated fix or validation -> Tests -> Browser journey -> Evidence and PR**

Every required stage must pass or be explicitly recorded as skipped with a
visible risk. FixLab never reports a skipped or timed-out gate as successful.

## What FixLab provides

- **Repository-aware, isolated changes:** project instructions, scoped diagnosis,
  dedicated worktrees, and owned processes.
- **Focused validation:** repository-defined tests, builds, API checks, and
  Playwright journeys with assertions, screenshots, traces, and explicit results.
- **Early draft PRs:** publish after focused regression checks while independent
  validation continues; readiness depends on completed gates and reviewed risks.
- **Resumable workflows:** handle sign-in, blockers, manual validation, and
  follow-up instructions without restarting the investigation.

FixLab supports three primary modes:

| Mode | Purpose |
| --- | --- |
| **Fix and validate** | Diagnose a defect or small enhancement, make the smallest safe change, and run required validation |
| **Validate only** | Verify an existing change or pull request without modifying source |
| **Playwright validation only** | Run the shortest browser-focused path and preserve browser evidence |

## Safe by design

- Application-specific behavior remains in the application repository.
- Local services bind to `127.0.0.1`.
- Only FixLab-owned processes and artifact directories may be stopped or
  removed.
- Credentials, browser state, private endpoints, and customer data are never
  stored in source, prompts, logs, or durable caches.
- Authentication, unsafe-data access, deployment, and pull-request publication
  remain human-controlled.

Read the complete [security model](docs/security.md).

## Current availability

FixLab includes a dependency-free CLI, compatible runtime agents, a local
single-user dashboard, manual/ADO intake, and onboarding templates.
It does not provide a hosted multi-user broker, shared dashboard, or managed
runner service. See [Architecture](docs/architecture.md) for operational details.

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

See [`specs/v1`](specs/v1) for versioned contracts and
[`templates/repository-profile.json`](templates/repository-profile.json)
for a generic profile.

## Credits

**Author:** Monalisa Biswal

**Advisory:** Heheng Li

---

<p align="center">
  Copyright &copy; 2026 FixLab Contributors. All rights reserved.<br>
  Released under the <a href="LICENSE">MIT License</a>.
</p>
