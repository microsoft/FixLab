<p align="center">
  <img src="assets/fixlab-logo.svg" width="180" alt="FixLab logo">
</p>

<h1 align="center">FixLab</h1>

<p align="center">
  From a bug or small enhancement to a tested, evidence-backed pull request.
</p>

FixLab coordinates repository-aware diagnosis, scoped code changes, focused
tests, and Playwright validation through **Agency Copilot** or **GitHub Copilot**.
It supports React/.NET applications and backend-only API validation.
Application-specific configuration stays in the application's repository.

## Get started

Install and sign in to a supported Copilot runtime, open the application
checkout, and paste:

```text
Install or reuse FixLab, register its MCP server, and onboard this repository
with --runtime copilot. Follow FIXLAB-SETUP.md if supplied; otherwise use:
https://github.com/microsoft/FixLab/blob/main/docs/installation.md
Review the real profile and setup plan with me before each change.
Ask me for missing setup details; do not guess paths or settings.
Use Microsoft Edge by default for required browser validation. Review feed
access, dedicated browser SSO and private-state protection; run Doctor.
Ask before starting or reusing the matching dashboard. I will complete MFA.
Preserve my code and running services. Do not start a job or publish changes.
```

For manual setup, use [installation.md](installation.md). See the
[setup guide](docs/FIXLAB-SETUP.md), [detailed installation](docs/installation.md),
or [Word quickstart](docs/FixLab-Installation-Guide-Quickstart.docx) for more.

## What FixLab does

- Fixes bugs and small enhancements with scoped changes and validation evidence.
- Validates existing changes or PRs without changing source.
- Runs focused browser or API validation.
- Optionally watches explicitly tagged Azure DevOps tickets assigned to you.

FixLab normally creates an authorized draft PR after focused checks, then asks
for review and whether developer-local live testing is possible. It does not
present unavailable or failed validation as passed.

## Use the dashboard

After setup, ask Copilot to start or reuse the dashboard, or run:

```powershell
fixlab dashboard C:\source\application --port 4317 --runtime copilot
```

Open the printed local URL. See the [dashboard user guide](docs/getting-started.md)
for jobs, approvals, reports, recovery, and shutdown. For the optional
tagged-ticket watcher, see the [watcher reference](docs/commands.md#tagged-ticket-watcher).

## Documentation

| Guide | Covers |
| --- | --- |
| [Installation](docs/installation.md) | Prerequisites, setup, and updates |
| [Dashboard user guide](docs/getting-started.md) | Requests, validation, and results |
| [Architecture and benefits](docs/architecture-overview.md) | Components, workflow, and trust boundaries |
| [Repository onboarding](docs/repository-onboarding.md) | Profiles, worktrees, and integrations |
| [Troubleshooting](docs/troubleshooting.md) | Common setup and runtime blockers |
| [All documentation](docs/README.md) | Technical and contributor references |

## Safety and contributing

FixLab is a single-user local tool. Authentication, sensitive actions,
deployment, and publication retain their approval requirements. Never put
credentials, browser state, private endpoints, or customer data in prompts,
source, or logs. See the [security model](docs/security.md).

See [Contributing](CONTRIBUTING.md) for setup and the `npm run validate` gate.
Install from GitHub until npm/marketplace publication is available; see
[GitHub releases](https://github.com/microsoft/FixLab/releases) for versions.

## Author

FixLab developed by Mondalisa Biswal.

---

<p align="center">
  Copyright &copy; 2026 FixLab Contributors. All rights reserved.<br>
  Released under the <a href="LICENSE">MIT License</a>.
</p>
