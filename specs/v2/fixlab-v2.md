# FixLab V2 implementation specification

## Status

**Proposed target architecture.** This specification preserves existing FixLab
behavior while evolving the product into a secure, reusable,
technology-independent engineering automation platform.

Package names and commands marked as proposed remain unconfirmed until the
implementation and release process approve them.

## Objective

FixLab V2 shall support:

- automatic repository and connected-system onboarding;
- technology-independent repository profiles and execution;
- multiple components and stacks in one repository;
- independent investigation, testing, evidence, remediation and feature
  development capabilities;
- authenticated local and approved hosted live validation;
- SAP development through approved connected-system providers;
- reusable QA, regression planning and test specifications;
- ADO, GitHub, IcM, S360 and Copilot integrations;
- controlled pull requests and SAP transport workflows;
- MCP and Microsoft 365 plugin consumption of the common engine.

The implementation shall preserve existing FixLab users and repositories.
Technology-specific behavior belongs in profiles, adapters, integrations and
skills rather than the core engine.

## Consolidated requirements

| # | Requirement | Proposed change | Priority |
|---|---|---|---|
| 1 | Easy installation | One common installable FixLab package | P1 |
| 2 | Automatic onboarding | Discover repository capabilities automatically | P1 |
| 3 | Technology independence | Remove hardcoded technology assumptions | P1 |
| 4 | Unknown technology support | Use Copilot-assisted discovery and generic runners | P1 |
| 5 | Multi-stack repositories | Support multiple application components | P1 |
| 6 | SAP development | Support connected-system execution through approved generic providers | P1 |
| 7 | SAP configuration | Use approved backend interfaces before UI automation | P2 |
| 8 | Independent skills | Execute individual capabilities without a full workflow | P1 |
| 9 | Reusable QA | Store, import and execute reusable test specifications | P1 |
| 10 | Regression testing | Identify dependent files and impacted components | P1 |
| 11 | Live validation | Support local and approved hosted applications | P0 |
| 12 | M365 authentication | Support isolated Entra ID browser authentication | P0 |
| 13 | Credential protection | Centralize input and output security controls | P0 |
| 14 | Permission isolation | Enforce capability-specific authorization | P0 |
| 15 | Evidence isolation | Associate evidence with execution attempts | P0 |
| 16 | Retry and recovery | Safely restore jobs and switch environments | P0 |
| 17 | ADO integration | Preserve bug intake and watcher execution | P1 |
| 18 | IcM integration | Preserve incident and trace investigation | P1 |
| 19 | S360 integration | Preserve security-remediation workflows | P1 |
| 20 | Audit trail | Preserve prompts, tool actions and validation evidence | P0 |
| 21 | Human review | Maintain controlled PR and SAP transport workflows | P0 |
| 22 | MCP integration | Expose bounded FixLab execution capabilities | P2 |
| 23 | M365 plugin | Package reusable enterprise engineering workflows | P2 |
| 24 | GitHub Copilot plugin | Package developer-facing capabilities | P2 |
| 25 | Backward compatibility | Preserve existing FixLab users and repositories | P0 |
| 26 | Feature development | Support enhancements in addition to bug fixes | P1 |
| 27 | Installation reliability | Validate package contents and clean installations | P1 |

These are engineering priorities, not official security classifications.

## Target foundations

Build FixLab around seven reusable foundations:

1. Automatic Onboarding Engine
2. Technology-Independent Execution Engine
3. Security and Authentication Gateway
4. Reusable Skill and Capability Registry
5. Regression and QA Engine
6. Evidence and Audit Manager
7. MCP and Plugin Integration Layer

React, .NET, C++, SAP, Python, ADO, IcM, S360 and M365 shall connect through
profiles, execution providers, reusable skills or approved integrations.

## Proposed file structure

```text
FixLab/
├── bin/fixlab.js
├── cli/
│   ├── init.js
│   ├── doctor.js
│   ├── validate.js
│   └── update.js
├── onboarding/
│   ├── onboarding-service.js
│   ├── repository-scanner.js
│   ├── technology-detector.js
│   ├── component-detector.js
│   ├── command-discovery.js
│   ├── copilot-discovery.js
│   ├── prerequisite-checker.js
│   ├── profile-generator.js
│   ├── profile-validator.js
│   └── profile-migration.js
├── core/
│   ├── execution-engine.js
│   ├── execution-context.js
│   ├── capability-registry.js
│   ├── stage-registry.js
│   ├── profile-loader.js
│   ├── job-manager.js
│   ├── attempt-manager.js
│   ├── dependency-analyzer.js
│   └── result-normalizer.js
├── security/
│   ├── credential-policy.js
│   ├── input-validator.js
│   ├── output-sanitizer.js
│   ├── authorization-policy.js
│   ├── execution-policy.js
│   ├── workspace-policy.js
│   ├── target-policy.js
│   └── artifact-policy.js
├── authentication/
│   ├── authentication-manager.js
│   ├── session-provider.js
│   ├── interactive-entra-provider.js
│   └── protected-browser-executor.js
├── runners/
│   ├── command-runner.js
│   ├── build-runner.js
│   ├── test-runner.js
│   ├── application-runner.js
│   ├── browser-runner.js
│   ├── api-runner.js
│   ├── native-runner.js
│   └── external-tool-runner.js
├── adapters/
│   ├── generic-adapter.js
│   ├── adapter-registry.js
│   ├── node-adapter.js
│   ├── dotnet-adapter.js
│   ├── cpp-adapter.js
│   ├── python-adapter.js
│   ├── java-adapter.js
│   └── sap/
│       ├── sap-adapter.js
│       ├── sap-object-discovery.js
│       ├── sap-dependency-analyzer.js
│       ├── sap-development-provider.js
│       ├── sap-configuration-provider.js
│       ├── sap-validation-provider.js
│       └── sap-transport-provider.js
├── integrations/
│   ├── ado-provider.js
│   ├── github-provider.js
│   ├── copilot-provider.js
│   ├── icm-provider.js
│   ├── s360-provider.js
│   ├── sap-adt-mcp-provider.js
│   ├── sap-odata-provider.js
│   └── sap-backend-provider.js
├── testing/
│   ├── test-registry.js
│   ├── qa-importer.js
│   ├── regression-planner.js
│   ├── test-generator.js
│   ├── test-selector.js
│   └── coverage-analyzer.js
├── evidence/
│   ├── evidence-manager.js
│   ├── artifact-manifest.js
│   ├── audit-trail.js
│   ├── report-generator.js
│   └── validation-summary.js
├── skills/common/
├── skills/technology/
├── mcp-server/server.js
├── mcp-server/tools/
├── plugins/github-copilot/
├── plugins/microsoft-365/
├── schemas/
├── templates/
├── examples/
├── dashboard/
├── agents/
├── prompts/
├── test/
├── e2e/
└── docs/
```

This is a proposed logical module layout. Existing implementations shall be
reused before creating new modules.

## Existing areas to modify

| Existing area | Proposed implementation |
|---|---|
| `bin/fixlab.js` | Automatic onboarding, prerequisites and capability-driven commands |
| `dashboard/server.js` | Shared engine, onboarding APIs, job recovery and attempt isolation |
| `dashboard/browser-targets.js` | Target validation, isolated authentication and approved environments |
| `dashboard/runtime-requests.js` | Credential protection and capability-specific authorization |
| `dashboard/testing.js` | Reusable QA, generic runners and multi-component testing |
| `dashboard/intake.js` | Secure ADO intake and imported test specifications |
| `dashboard/public/index.html` | Automatic onboarding and dynamic capabilities |
| `dashboard/public/app.js` | Component selection, discovery and evidence isolation |
| `dashboard/public/styles.css` | Onboarding and validation experience |
| `dashboard/public/test-specifications.js` | Reusable test selection and execution |
| `templates/repository-profile.json` | Technology-independent versioned configuration |
| `templates/fixlab-autofix.agent.md` | Capability-driven agent guidance |
| `agents/fixlab.md` | Updated common workflow |
| `.github/agents/fixlab-autofix.agent.md` | Agent guidance parity |
| `com.github.copilot/agents/fixlab.agent.md` | Packaged agent guidance parity |
| `prompts/fixlab.pr.prompt.md` | PR readiness and approval gates |
| `specs/v1/autofix-loop.md` | Versioned lifecycle and execution rules |
| `package.json` | Distribution and CLI configuration |
| `README.md` | Installation, onboarding and verified technology support |
| `docs/architecture.md` | Common engine and security model |
| `docs/commands.md` | Updated CLI and execution modes |
| Existing watchers | Shared engine and authorization integration |
| Existing CI workflows | Security, compatibility and multi-stack validation |

The current branch and working tree shall be inspected before implementation.
Unrelated working-tree changes shall remain intact.

## Automatic installation and onboarding

The proposed developer experience is:

```text
npm install -g @fixlab/cli
fixlab doctor
fixlab init
fixlab dashboard
```

The package name and commands are proposed and not confirmed published
interfaces.

Onboarding shall:

1. locate the selected repository;
2. read manifests and project files;
3. discover frontend, backend and other components;
4. inspect README files and CI definitions;
5. identify build, test and startup commands;
6. check installed prerequisites;
7. generate a repository profile;
8. display discovered capabilities;
9. require user review and approval; and
10. save the approved profile.

For unfamiliar technologies, the existing Copilot SDK may propose
configuration from repository evidence. The onboarding agent shall not execute
discovered commands or grant permissions itself.

## Technology-independent profiles

Every repository or connected system shall use a versioned execution profile.
Ordinary new technology support shall not require core engine changes.

Example profile shape:

```json
{
  "schemaVersion": 2,
  "workspaceType": "repository",
  "components": [
    {
      "id": "frontend",
      "technology": "react",
      "path": "frontend",
      "capabilities": ["build", "unit-test", "browser-validation"],
      "commands": {
        "build": {
          "executable": "npm",
          "args": ["run", "build"]
        }
      }
    },
    {
      "id": "backend",
      "technology": "dotnet",
      "path": "backend",
      "capabilities": ["build", "unit-test", "api-validation"],
      "commands": {
        "build": {"executable": "dotnet", "args": ["build"]},
        "test": {"executable": "dotnet", "args": ["test"]}
      }
    }
  ],
  "testing": {
    "runners": [],
    "includeDependentComponents": true
  },
  "validation": {
    "allowedEnvironments": ["DEV", "SIT"],
    "targets": []
  },
  "authentication": {
    "provider": "interactive-entra",
    "sessionPolicy": "isolated"
  }
}
```

Paths and commands are illustrative. FixLab shall discover actual values.

| Technology | Execution mechanism |
|---|---|
| React | Generic runner and repository scripts |
| Angular | Generic runner and repository scripts |
| Vue | Generic runner and repository scripts |
| .NET | dotnet CLI |
| C++ | Configured compiler and native test runner |
| Python | Configured Python environment |
| Java | Maven or Gradle |
| Go | Go toolchain |
| Rust | Cargo |
| SAP Fiori | UI5 or repository-defined tooling |
| SAP ABAP | Approved generic connected-system provider |
| SAP configuration | Supported SAP interfaces |
| Unknown framework | Copilot-assisted discovery and generic runner |

## SAP connected-system support

FixLab shall support local repository execution and connected-system execution.
SAP ABAP belongs primarily to connected-system execution.

Required SAP capabilities include:

- ABAP object investigation;
- CDS and RAP development;
- where-used and dependency analysis;
- syntax checks;
- authorized activation;
- ABAP Unit and ATC where exposed;
- OData testing;
- Fiori browser validation;
- transport evidence; and
- SAP configuration verification.

External SAP guidance is optional and has no default source. A repository or
administrator may explicitly approve and version-pin guidance sources. Local
instructions and installed runtime skills are discovered where supported, but
no external skill repository is required.

For SAP configuration, prefer approved BAPI, class or method, RFC, OData
service or ABAP report operations. UI automation is permitted only when
appropriate. Actual operations shall be discovered and validated against the
installed SAP integration.

## Reusable skills

Capabilities shall execute independently:

| Skill | Responsibility |
|---|---|
| `fixlab-orchestrator` | Complete engineering workflow |
| `fixlab-onboarding` | Repository and system discovery |
| `fixlab-investigation` | Root-cause investigation |
| `fixlab-icm-investigation` | Incident and trace analysis |
| `fixlab-s360-remediation` | Security finding investigation |
| `fixlab-feature-development` | Enhancement implementation |
| `fixlab-impact-analysis` | Identify dependent components |
| `fixlab-code-remediation` | Generate bounded fixes |
| `fixlab-regression-planning` | Identify regression scenarios |
| `fixlab-test-generation` | Generate relevant test scripts |
| `fixlab-build-validation` | Run configured builds |
| `fixlab-api-validation` | Execute approved API tests |
| `fixlab-live-validation` | Authenticated application validation |
| `fixlab-evidence-reporting` | Produce sanitized evidence |
| `fixlab-pr-preparation` | Prepare changes for human review |
| `fixlab-sap-development` | Coordinate approved SAP development |

## Security model

Security controls shall be implemented before broader enterprise adoption.

| Requirement | Implementation |
|---|---|
| Credential protection | Central validation and sanitization |
| Browser authentication | Protected authentication broker |
| Tool permissions | Server-side capability authorization |
| Authentication helpers | Sign-in-only permissions |
| Reporting helpers | Sanitized evidence access only |
| Workspace access | Canonical path and filesystem restrictions |
| Process execution | Isolated, bounded command runner |
| Environment access | Explicitly approved targets |
| Imported work items | Untrusted-data handling |
| Diagnostic exports | Trusted artifact allowlist |
| PR publication | Separately authorized |
| SAP changes | Approved system, package and operation scope |

Agent instructions shall not be treated as the security boundary. A general
shell process with the same unrestricted identity shall not bypass logical
permission checks.

## Authenticated live validation

FixLab shall support interactive Microsoft Entra ID authentication through a
protected execution environment:

- respect MFA and Conditional Access;
- keep authentication state away from model-accessible files;
- isolate sessions by user and target environment;
- never return browser tokens or cookies to the agent;
- exclude authentication files from diagnostic exports;
- expire and invalidate sessions appropriately; and
- separate authentication from business-update authorization.

A Microsoft 365 Copilot login shall not be assumed to authenticate FixLab's
browser session.

## Reusable QA and regression

FixLab shall support existing unit tests, generated regressions, reusable
functional QA, imported ADO tests, API tests, browser tests, native tests and
SAP tests.

Impact analysis shall identify changed files and dependent components. Actual
coverage and limitations shall be reported; FixLab shall not claim complete
coverage without evidence that dependencies are known and relevant checks
executed.

For a full-stack scenario, FixLab may validate frontend behavior, backend
status handling, duplicate prevention, SAP or backend validation, related
product hierarchies, API responses and browser behavior, but only within
approved systems and test data.

## Execution modes

| Mode | Applicable execution |
|---|---|
| Investigate only | Read-only analysis |
| Impact analysis only | Changed and dependent files |
| Fix only | Authorized code changes |
| Generate tests only | Test creation |
| Test only | Existing or reusable test execution |
| Build only | Configured build validation |
| API only | Approved API validation |
| Playwright only | Approved live-site validation |
| SAP investigation | Read-only connected-system analysis |
| Full engineering workflow | Applicable stages through review |
| Evidence only | Existing sanitized evidence |
| Feature development | Requirements through implementation and tests |

Permissions shall match the selected mode.

## Attempts and environment switching

Every execution attempt shall have an immutable identity and isolated evidence:

```json
{
  "jobId": "job-001",
  "attemptId": "attempt-002",
  "repositoryId": "sample-app",
  "commitSha": "verified-source-revision",
  "environment": "SIT",
  "targetId": "approved-sit-target",
  "executionMode": "live-validation",
  "authorizationScope": "approved-read-only"
}
```

When switching environments:

- create a new attempt;
- re-evaluate authorization;
- regenerate target-specific instructions;
- validate authentication;
- isolate screenshots and evidence;
- preserve earlier attempts; and
- never present DEV evidence as SIT proof.

Historical jobs with removed targets shall remain readable without preventing
dashboard startup.

## ADO, IcM, S360 and GitHub integrations

Every provider shall implement a common normalization contract for the execution
and evidence model.

| Integration | Capability |
|---|---|
| ADO | Bugs, features, user stories and test specifications |
| ADO watcher | Authorized automated processing |
| GitHub | Repository and PR operations |
| IcM | Incident investigation and approved trace access |
| S360 | Security finding investigation and remediation |
| ADX/KQL | Approved telemetry and investigation queries |
| SAP | Approved development and backend operations |

## Feature development and SDLC

FixLab shall support enhancements as well as defect remediation.

| SDLC stage | Proposed capability |
|---|---|
| Requirements | Analyze acceptance criteria |
| Design | Generate affected-component design |
| Implementation | Apply authorized changes |
| Unit testing | Generate and execute relevant tests |
| Regression | Identify dependent functionality |
| Integration validation | API and service testing |
| Functional validation | Browser or approved external tests |
| Security validation | Relevant approved checks |
| Review | Generate PR and evidence |
| Deployment | Integrate with existing approved deployment process |
| Post-deployment validation | Verify the deployed revision and behavior |

Deployment shall remain separately authorized. A local build or browser test
shall not be treated as proof of production deployment.

## MCP and plugin interfaces

Proposed MCP tools:

| Tool | Responsibility |
|---|---|
| `discover_repository` | Discover repository capabilities |
| `get_repository_capabilities` | Retrieve verified configuration |
| `investigate_issue` | Investigate a bug or incident |
| `analyze_impact` | Analyze affected components |
| `generate_regression_plan` | Identify relevant test scenarios |
| `generate_tests` | Generate authorized test files |
| `run_validation` | Execute registered validation capabilities |
| `validate_live_site` | Validate an approved application |
| `get_job_status` | Retrieve job progress |
| `get_evidence_report` | Return sanitized evidence |
| `prepare_pull_request` | Prepare changes for review |

Long-running tools shall return a job identifier and later support status and
evidence retrieval. Plugins shall not expose unrestricted shell execution.

## Implementation roadmap

| Phase | Deliverable | Priority |
|---|---|---|
| 1 | Review branch and resolve confirmed security defects | P0 |
| 2 | Authentication and permission isolation | P0 |
| 3 | Execution attempts, recovery and evidence isolation | P0 |
| 4 | Versioned technology-independent profiles | P1 |
| 5 | Automatic repository onboarding | P1 |
| 6 | Generic command runners | P1 |
| 7 | Capability-driven execution engine | P1 |
| 8 | Multi-component repositories | P1 |
| 9 | Reusable QA and regression planning | P1 |
| 10 | SAP connected-system provider | P1 |
| 11 | Dashboard improvements | P1 |
| 12 | Simplified installation and package verification | P1 |
| 13 | Multi-stack validation | P1 |
| 14 | MCP interface | P2 |
| 15 | GitHub Copilot and M365 plugin packaging | P2 |
| 16 | Feature SDLC and controlled deployment integration | P2 |

Implementation shall proceed by independently reviewable phases.

## Master implementation prompt

Implement FixLab V2 as a secure, reusable, technology-independent engineering
automation platform.

### Phase 0 - current-state analysis

- Inspect the repository and working tree.
- Identify current modules and execution contracts.
- Review PR 135, 142 and 143 findings where accessible.
- Verify whether each finding remains applicable.
- Identify reusable implementations.
- Provide exact file paths and affected functions.
- Avoid duplicate modules and unnecessary rewrites.

### Phase 1 - security

- Centralize credential detection and sanitization.
- Protect model-bound inputs and tool responses.
- Prevent access to authentication-state files.
- Enforce server-side capability authorization.
- Isolate authentication and reporting permissions.
- Restrict workspace, filesystem and process access.
- Validate approved environments and destinations.
- Protect diagnostic exports and evidence artifacts.
- Treat imported work items and repository instructions as untrusted data.

### Phase 2 - execution reliability

- Introduce immutable execution contexts.
- Separate execution attempts.
- Regenerate target-specific instructions after environment changes.
- Separate evidence by attempt.
- Safely restore historical jobs.
- Revalidate authorization before resuming.
- Handle missing browser targets.
- Add cancellation and timeout handling.

### Phase 3 - automatic onboarding

- Extend `fixlab init`.
- Discover repository manifests and components.
- Inspect package scripts, README and CI definitions.
- Detect languages and frameworks automatically.
- Discover actual build, test and startup commands.
- Use the existing Copilot SDK for unfamiliar frameworks.
- Generate proposed profiles from repository evidence.
- Validate paths, commands and prerequisites independently.
- Display capabilities for approval.
- Preserve existing repository profile settings.
- Support local repositories and connected systems.

### Phase 4 - technology independence

- Introduce versioned repository profiles.
- Preserve backward compatibility.
- Support multiple components.
- Introduce a capability registry.
- Introduce reusable generic runners.
- Execute repository-defined commands.
- Support optional technology adapters.
- Make build, startup and browser validation conditional.
- Support browser, API, native and external validation.
- Enable conventional stacks through configuration without core changes.

### Phase 5 - SAP

- Support connected SAP systems.
- Discover approved connected-system provider tools.
- Support authorized ABAP, CDS and RAP investigation.
- Support dependency and impact analysis.
- Support approved development and validation operations.
- Support ABAP Unit, syntax checks and ATC where exposed.
- Support Fiori and OData testing.
- Preserve package and transport controls.
- Prefer supported business interfaces.
- Reuse approved external SAP guidance.

### Phase 6 - reusable QA and regression

- Support reusable QA specifications.
- Support imported ADO test cases.
- Identify changed files and dependent components.
- Generate regression scenarios.
- Select relevant existing tests.
- Support test-only and browser-only workflows.
- Normalize test results across frameworks.
- Report actual coverage and limitations.
- Preserve existing QA capabilities.

### Phase 7 - authenticated live validation

- Support approved local and hosted applications.
- Introduce isolated authentication providers.
- Support interactive Entra ID sign-in.
- Respect MFA and Conditional Access.
- Protect session cookies and tokens.
- Separate user and environment sessions.
- Prevent model or general-shell access to credentials.
- Require separate authorization for business updates.
- Sanitize browser evidence and traces.

### Phase 8 - dashboard

- Introduce automatic onboarding.
- Display technologies and components.
- Display discovered commands and evidence sources.
- Display missing prerequisites and readiness.
- Allow profile review.
- Support independent execution modes.
- Support component and target selection.
- Display environment and execution attempt.
- Preserve historical evidence.
- Display actual validation limitations.

### Phase 9 - integrations

- Preserve ADO and GitHub integrations.
- Preserve ADO watcher functionality.
- Preserve IcM and S360 workflows.
- Preserve Copilot SDK integration.
- Reuse common execution and security policies.

### Phase 10 - feature development

- Support feature requests and enhancements.
- Analyze acceptance criteria.
- Generate implementation and validation plans.
- Apply bounded authorized changes.
- Generate applicable regressions.
- Preserve human review and deployment controls.
- Distinguish implementation, validation and deployment.

### Phase 11 - plugin readiness

- Introduce a common execution interface.
- Expose bounded MCP capabilities.
- Support asynchronous jobs.
- Support status and sanitized evidence retrieval.
- Separate common skills from technology guidance.
- Prepare GitHub Copilot and M365 integration.
- Do not expose unrestricted shell execution.

### Phase 12 - installation and validation

- Simplify installation.
- Add prerequisite readiness checks.
- Preserve existing CLI behavior.
- Verify package contents.
- Validate clean installation from an empty cache.
- Validate native dependencies.
- Add security and reliability regressions.
- Validate existing supported repositories.
- Validate a previously unsupported conventional stack.
- Validate multi-component repositories.
- Validate connected SAP capabilities where available.
- Update README and quick-guide documentation.

## Mandatory constraints

- Preserve all existing working FixLab features.
- Preserve unrelated working-tree changes.
- Preserve existing repository profile settings.
- Use verified paths and commands.
- Preserve running applications.
- Do not install dependencies without authorization.
- Do not authenticate without authorization.
- Do not grant blanket tool permissions.
- Do not modify live business data without authorization.
- Do not change package feeds without approved replacement URLs.
- Do not bypass SAP-supported business logic.
- Preserve human review and PR approval.
- Preserve SAP authorization and transport processes.
- Do not expose secrets to the AI model.
- Do not silently suppress validation failures.
- Distinguish passed, failed, blocked, not-run, not-applicable, cancelled and
  partial results.

## Required deliverables

1. Current-state assessment.
2. Existing file and function changes.
3. Proposed new files and responsibilities.
4. Backward compatibility assessment.
5. Security impact assessment.
6. Implementation by independently reviewable phases.
7. Unit and integration tests.
8. Multi-stack validation evidence.
9. Updated installation and onboarding instructions.
10. Updated quick guide.
11. Remaining limitations.

## Start and delivery rules

Start with read-only analysis. Present the exact file-level implementation plan
before editing. Implement approved phases incrementally.

Do not claim completion without corresponding execution and validation
evidence.

## Final acceptance criteria

FixLab V2 is ready when:

- a developer can install FixLab once and onboard multiple repositories;
- technologies are discovered without manual stack selection;
- an unsupported conventional framework can be onboarded without core engine
  changes;
- React and .NET repositories can validate together;
- connected SAP systems can participate through approved providers;
- individual investigation, testing and evidence capabilities can execute
  independently;
- Entra-authenticated browser validation does not expose authentication state;
- regression testing covers verified dependent components;
- every result is associated with the correct execution attempt and
  environment;
- Pilot application, ADO watcher, IcM and S360 workflows remain functional;
- installation and backward compatibility are verified; and
- GitHub Copilot and M365 consume the same bounded capabilities where
  supported.
