#!/usr/bin/env node

import {
  existsSync,
  readFileSync,
  statSync
} from "node:fs";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { dashboardAudit, dashboardControl, dashboardConversation } from "./dashboard-client.js";
import { conversationOperations } from "../dashboard/conversation-operations.js";
import { scanRepositoryCapabilities } from "../onboarding/onboarding-service.js";
import { migrateProfile } from "../onboarding/profile-migration.js";
import { resolveGuidance } from "../integrations/guidance-resolver.js";
import { publicProviderMetadata, publicSapContext } from "../dashboard/provider-settings.js";
import { inspectProfileModelPreferences, safeModelText } from "../dashboard/model-preferences.js";
import { containsCredential } from "../security/credential-policy.js";
import { planRegression } from "../testing/regression-planner.js";
import { spawnSync } from "node:child_process";

const protocolVersion = "2024-11-05";
let supportsApps = false;
const tools = [
  {
    name: "fixlab_investigate_issue",
    description: "Normalize an issue for read-only investigation without executing commands or changing source.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        issue: {
          type: "object",
          properties: {
            id: { type: ["string", "number"] },
            title: { type: "string" },
            description: { type: "string" }
          },
          additionalProperties: false
        }
      },
      required: ["repository", "issue"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_analyze_impact",
    description: "Map changed repository paths to configured components for read-only impact analysis.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        changedPaths: {
          type: "array",
          items: { type: "string" },
          maxItems: 500
        }
      },
      required: ["repository", "changedPaths"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_generate_regression_plan",
    description: "Generate a bounded regression plan from changed components and supplied scenarios.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        changedComponents: {
          type: "array",
          items: { type: "string" },
          maxItems: 100
        },
        scenarios: {
          type: "array",
          items: { type: "object" },
          maxItems: 100
        }
      },
      required: ["repository"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_generate_tests",
    description: "Return a proposed test plan without creating or modifying test files.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        changedPaths: {
          type: "array",
          items: { type: "string" },
          maxItems: 500
        },
        framework: { type: "string", maxLength: 100 }
      },
      required: ["repository"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_run_validation",
    description: "Report registered validation commands. This read-only tool never executes them.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" }
      },
      required: ["repository"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_validate_live_site",
    description: "Read-only live-site validation contract. Execution requires the authorized dashboard or CLI.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        environment: { type: "string", maxLength: 100 }
      },
      required: ["repository"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_get_job_status",
    description: "Retrieve sanitized status for a persisted local FixLab job.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        jobId: { type: "string", maxLength: 128 }
      },
      required: ["repository"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_get_evidence_report",
    description: "Retrieve sanitized persisted evidence for a local FixLab job.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        jobId: { type: "string", maxLength: 128 }
      },
      required: ["repository"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_prepare_pull_request",
    description: "Return PR-readiness information without publishing or changing a pull request.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        jobId: { type: "string", maxLength: 128 }
      },
      required: ["repository"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_discover_guidance",
    description: "Resolve approved local and explicitly pinned guidance sources without executing or downloading them.",
    inputSchema: {
      type: "object",
      properties: {
        repository: {
          type: "string",
          description: "Absolute or current-directory-relative repository path."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "fixlab_discover_repository",
    description: "Discover repository components and manifests without executing commands.",
    inputSchema: {
      type: "object",
      properties: {
        repository: {
          type: "string",
          description: "Absolute or current-directory-relative repository path."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "fixlab_get_repository_capabilities",
    description: "Return normalized repository profile capabilities and legacy migration preview.",
    inputSchema: {
      type: "object",
      properties: {
        repository: {
          type: "string",
          description: "Absolute or current-directory-relative repository path."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "fixlab_inspect_repository",
    annotations: { readOnlyHint: true },
    description:
      "Inspect whether a repository has a parseable FixLab profile and summarize its configured validation surfaces.",
    inputSchema: {
      type: "object",
      properties: {
        repository: {
          type: "string",
          description: "Absolute or current-directory-relative repository path."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "fixlab_validation_commands",
    annotations: { readOnlyHint: true },
    description:
      "Read the repository-owned package scripts that participate in FixLab validation without executing them.",
    inputSchema: {
      type: "object",
      properties: {
        repository: {
          type: "string",
          description: "Absolute or current-directory-relative repository path."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "fixlab_dashboard_status",
    annotations: { readOnlyHint: true },
    description: "Read compact status, waiting state and any pending question from an existing loopback dashboard. Use fixlab_dashboard_audit to show recorded execution in an MCP Apps chat panel; present job.auditTrailUrl as the dashboard fallback when apps are unavailable. Ask the user using the host's question UI; never assume approval. Safe live questions include a requestId for an explicit answer; native permissions and sensitive questions stay in the dashboard. Does not start or modify jobs.",
    inputSchema: {
      type: "object",
      properties: { repository: { type: "string" }, port: { type: "integer", minimum: 1, maximum: 65535 } },
      required: ["repository", "port"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_dashboard_reply",
    annotations: { readOnlyHint: false },
    description: "Submit the user's explicit answer to the exact dashboard instance and same job returned by status. For a live runtime-question with responseChannel=conversation, use action=answer, its requestId and the user's exact answer or offered choice as details; this continues the same executor without retrying. Never infer confirmed=true. For workspace reuse, review the diff with the user and send the approved branch/fingerprint. Cannot grant runtime permissions or bypass authentication or required gates. Read status again after conflicts.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        port: { type: "integer", minimum: 1, maximum: 65535 },
        instanceId: { type: "string" }, jobId: { type: "string" },
        confirmed: { type: "boolean", const: true },
        action: { type: "string", enum: ["answer", "comment", "continue", "retry", "skip", "manual-pass", "manual-fail"] },
        requestId: { type: "string", description: "Exact live question requestId from status, required only for action=answer." },
        details: { type: "string", minLength: 1, maxLength: 10000 },
        validationIntent: { type: "string", enum: ["scoped", "full", "affected"] },
        reviewedWorkspace: {
          type: "object",
          properties: { branch: { type: "string" }, fingerprint: { type: "string" } },
          required: ["branch", "fingerprint"],
          additionalProperties: false
        }
      },
      required: ["repository", "port", "instanceId", "jobId", "confirmed", "action", "details"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_dashboard_control",
    annotations: { readOnlyHint: false },
    description: "Run an existing FixLab dashboard operation authorized by the user: jobs/queue, configured gates, frontend, human authentication, scoped permissions, sessions and intake. Read status first and bind to its instance/job IDs (jobId=null when none). parameters uses that dashboard operation's existing JSON payload. confirmed=true represents actual user authorization, not permission to bypass normal guards. Prefer the dedicated reply tool for blocker answers. No arbitrary shell commands, URLs or credential access. A successful start is not evidence that validation passed.",
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        port: { type: "integer", minimum: 1, maximum: 65535 },
        instanceId: { type: "string" },
        jobId: { type: ["string", "null"] },
        operation: { type: "string", enum: Object.keys(conversationOperations) },
        parameters: { type: "object", additionalProperties: true },
        confirmed: { type: "boolean" }
      },
      required: ["repository", "port", "instanceId", "jobId", "operation", "parameters"],
      additionalProperties: false
    }
  },
  {
    name: "fixlab_dashboard_audit",
    title: "View FixLab audit trail",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    description: "Show an existing job's sanitized native SDK execution audit inside chat using MCP Apps. Read dashboard status first and use its exact instance, job and owning workspace repository/port. Searches, file-path hints, safe command names, completion status and committed-edit metadata only; raw arguments/results and private state are omitted. Does not run, resume or approve work. Clients without apps receive a dashboard link.",
    _meta: { ui: { resourceUri: "ui://fixlab/job-audit", visibility: ["model", "app"] } },
    inputSchema: {
      type: "object",
      properties: {
        repository: { type: "string" },
        port: { type: "integer", minimum: 1, maximum: 65535 },
        instanceId: { type: "string" },
        jobId: { type: "string" }
      },
      required: ["repository", "port", "instanceId", "jobId"],
      additionalProperties: false
    }
  }
].map(tool => ({
  ...tool,
  annotations: tool.annotations ?? { readOnlyHint: true },
  _meta: tool._meta ?? { ui: { visibility: ["model"] } }
}));

function textResult(value, isError = false) {
  const auditTrailUrl = value?.job?.auditTrailUrl ?? value?.state?.job?.auditTrailUrl;
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(value, null, 2)
      },
      ...(!isError && typeof auditTrailUrl === "string" &&
        /^http:\/\/127\.0\.0\.1:\d{1,5}\/\?auditJobId=[a-f0-9-]{36}&auditInstanceId=[a-f0-9-]{36}$/i.test(auditTrailUrl)
        ? [{ type: "text", text: `[View audit trail](${auditTrailUrl}) - Opens the same FixLab job's read-only recorded execution metadata.` }]
        : [])
    ],
    isError
  };
}

function resolveRepository(value) {
  const repository = resolve(
    typeof value === "string" && value.trim() ? value : process.cwd()
  );
  if (!existsSync(repository) || !statSync(repository).isDirectory()) {
    throw new Error("repository does not exist or is not a directory");
  }
  return repository;
}

function inspectRepository(repositoryValue) {
  const repository = resolveRepository(repositoryValue);
  const profilePath = join(
    repository,
    ".github",
    "fixlab",
    "repository-profile.json"
  );
  if (!existsSync(profilePath)) {
    return {
      repository,
      profileReady: false,
      profilePath,
      error: "repository profile is missing; run fixlab init"
    };
  }

  const profile = JSON.parse(readFileSync(profilePath, "utf8"));
  return {
    repository,
    profileReady: true,
    profilePath,
    name: profile.name ?? null,
    applicationNames: Object.keys(profile.applications ?? {}),
    environmentNames: Object.keys(profile.environments ?? {}),
    browserAutomationConfigured: Boolean(profile.browserAutomation),
    pullRequestPolicyConfigured: Boolean(profile.pullRequest)
  };
}

function validationCommands(repositoryValue) {
  const repository = resolveRepository(repositoryValue);
  const packagePath = join(repository, "package.json");
  if (!existsSync(packagePath)) {
    return {
      repository,
      packagePath,
      commands: {},
      error: "package.json is missing"
    };
  }
  const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
  const scripts = packageJson.scripts ?? {};
  const names = [
    "lint",
    "format:check",
    "docs:check",
    "test",
    "test:ci",
    "pack:check",
    "validate"
  ];
  return {
    repository,
    packagePath,
    commands: Object.fromEntries(
      names.filter((name) => scripts[name]).map((name) => [name, scripts[name]])
    )
  };
}

function readPersistedJobs(repository) {
  const gitResult = spawnSync("git", ["rev-parse", "--absolute-git-dir"], {
    cwd: repository,
    encoding: "utf8",
    shell: false
  });
  if (gitResult.status !== 0) {
    return [];
  }
  let gitDirectory = gitResult.stdout.trim();
  if (gitDirectory && !/^(?:[A-Za-z]:[\\/]|\/)/.test(gitDirectory)) {
    gitDirectory = join(repository, gitDirectory);
  }
  const historyPath = join(gitDirectory, "fixlab", "dashboard-jobs.json");
  if (!existsSync(historyPath)) {
    return [];
  }
  try {
    const parsed = JSON.parse(readFileSync(historyPath, "utf8"));
    return Array.isArray(parsed.jobs) ? parsed.jobs : [];
  } catch {
    return [];
  }
}

function publicModel(value) {
  return typeof value === "string" && value.length <= 128 && safeModelText(value) &&
    !containsCredential(value) ? value : null;
}

function publicModelPreferences(ai) {
  if (!ai || typeof ai !== "object" || Array.isArray(ai)) { return null; }
  let defaultModel = null;
  try {
    defaultModel = publicModel(inspectProfileModelPreferences({
      ai: { defaultModel: ai.defaultModel }
    }).aiDefaultModel);
  } catch {}
  const taskModels = {};
  const tasks = {
    sapDevelopment: "aiSapDevelopmentModel",
    browserValidation: "aiBrowserValidationModel",
    securityRemediation: "aiSecurityRemediationModel"
  };
  if (ai.taskModels && typeof ai.taskModels === "object" && !Array.isArray(ai.taskModels)) {
    for (const [task, field] of Object.entries(tasks)) {
      try {
        const preferences = inspectProfileModelPreferences({
          ai: { taskModels: { [task]: ai.taskModels[task] } }
        });
        const model = publicModel(preferences[field]);
        if (model) { taskModels[task] = model; }
      } catch {}
    }
  }
  return { defaultModel, taskModels };
}
function publicGuidanceSettings(repository, guidance) {
  if (!guidance || typeof guidance !== "object" || Array.isArray(guidance)) { return null; }
  const resolved = resolveGuidance(repository, { guidance });
  return {
    discoverLocalInstructions: guidance.discoverLocalInstructions !== false,
    discoverInstalledSkills: guidance.discoverInstalledSkills !== false,
    externalSkillSources: resolved.sources
      .filter((source) => source.kind === "external-guidance")
      .map(({ source, revision, approved }) => ({ url: source, revision, approved })),
    allowGenericGuidance: resolved.allowGenericGuidance
  };
}

function normalizeIssue(issue) {
  if (!issue || typeof issue !== "object") {
    throw new Error("issue must be an object");
  }
  return {
    id: issue.id ?? null,
    title: typeof issue.title === "string" ? issue.title.slice(0, 500) : "",
    description:
      typeof issue.description === "string"
        ? issue.description.slice(0, 10000)
        : ""
  };
}

function analyzeImpact(repository, changedPaths) {
  const profilePath = join(
    repository,
    ".github",
    "fixlab",
    "repository-profile.json"
  );
  const profile = existsSync(profilePath)
    ? migrateProfile(JSON.parse(readFileSync(profilePath, "utf8")))
    : null;
  const components = profile?.components ?? [];
  const affected = [];
  for (const component of components) {
    const paths = Array.isArray(component.paths)
      ? component.paths
      : component.path
        ? [component.path]
        : [];
    if (
      changedPaths.some((changedPath) =>
        paths.some(
          (componentPath) =>
            componentPath === "." ||
            changedPath === componentPath ||
            changedPath.startsWith(`${componentPath}/`)
        )
      )
    ) {
      affected.push({
        id: component.id ?? component.name ?? "component",
        technology: component.technology ?? "unknown",
        paths
      });
    }
  }
  return {
    changedPaths,
    affectedComponents: affected,
    limitations:
      affected.length === 0
        ? ["No component mapping could be verified from the repository profile."]
        : []
  };
}

async function toolCall(params = {}) {
  const repository = params.arguments?.repository;
  if (params.name === "fixlab_investigate_issue") {
    const repositoryPath = resolveRepository(repository);
    return textResult({
      repository: repositoryPath,
      issue: normalizeIssue(params.arguments?.issue),
      execution: "read-only",
      limitations: []
    });
  }
  if (params.name === "fixlab_analyze_impact") {
    const repositoryPath = resolveRepository(repository);
    const changedPaths = Array.isArray(params.arguments?.changedPaths)
      ? params.arguments.changedPaths
          .filter((path) => typeof path === "string")
          .slice(0, 500)
      : [];
    return textResult({
      repository: repositoryPath,
      ...analyzeImpact(repositoryPath, changedPaths)
    });
  }
  if (params.name === "fixlab_generate_regression_plan") {
    const repositoryPath = resolveRepository(repository);
    const changedComponents = Array.isArray(
      params.arguments?.changedComponents
    )
      ? params.arguments.changedComponents
          .filter((component) => typeof component === "string")
          .slice(0, 100)
      : [];
    const scenarios = Array.isArray(params.arguments?.scenarios)
      ? params.arguments.scenarios.slice(0, 100)
      : [];
    return textResult({
      repository: repositoryPath,
      execution: "plan-only",
      ...planRegression({
        changedComponents,
        scenarios
      })
    });
  }
  if (params.name === "fixlab_generate_tests") {
    const repositoryPath = resolveRepository(repository);
    const changedPaths = Array.isArray(params.arguments?.changedPaths)
      ? params.arguments.changedPaths
          .filter((path) => typeof path === "string")
          .slice(0, 500)
      : [];
    return textResult({
      repository: repositoryPath,
      execution: "plan-only",
      sourceModified: false,
      framework:
        typeof params.arguments?.framework === "string"
          ? params.arguments.framework.slice(0, 100)
          : null,
      changedPaths,
      testPlan:
        changedPaths.length > 0
          ? "Generate or select focused tests only for verified affected components."
          : "Add changed paths to generate a bounded test plan.",
      limitations: [
        "No test files are created by this read-only MCP tool."
      ]
    });
  }
  if (params.name === "fixlab_run_validation") {
    const repositoryPath = resolveRepository(repository);
    return textResult({
      repository: repositoryPath,
      execution: "blocked",
      status: "blocked",
      reason:
        "Validation execution requires the authorized FixLab CLI or dashboard.",
      commands: validationCommands(repositoryPath).commands
    });
  }
  if (params.name === "fixlab_validate_live_site") {
    const repositoryPath = resolveRepository(repository);
    return textResult({
      repository: repositoryPath,
      execution: "blocked",
      status: "blocked",
      environment:
        typeof params.arguments?.environment === "string"
          ? params.arguments.environment.slice(0, 100)
          : null,
      reason:
        "Live-site execution requires an authorized local FixLab dashboard or CLI session."
    });
  }
  if (
    params.name === "fixlab_get_job_status" ||
    params.name === "fixlab_get_evidence_report"
  ) {
    const repositoryPath = resolveRepository(repository);
    const jobs = readPersistedJobs(repositoryPath);
    const jobId =
      typeof params.arguments?.jobId === "string"
        ? params.arguments.jobId
        : "";
    const selected = jobId
      ? jobs.find((job) => job.id === jobId)
      : jobs[0] ?? null;
    if (!selected) {
      return textResult({
        repository: repositoryPath,
        status: "not-found",
        evidence: [],
        limitations: ["No matching sanitized local job record was found."]
      });
    }
    const savedModel = publicModel(selected.model);
    const requestedModel = publicModel(selected.requestedModel) ?? savedModel ?? "default";
    const effectiveModel = publicModel(selected.effectiveModel) ?? savedModel ?? null;
    if (params.name === "fixlab_get_job_status") {
      return textResult({
        repository: repositoryPath,
        jobId: selected.id,
        status: selected.status,
        requestedModel,
        effectiveModel,
        stages: selected.stages,
        canResume: false
      });
    }
    return textResult({
      repository: repositoryPath,
      jobId: selected.id,
      status: selected.status,
      evidence:
        selected.testEvidence
          ? [selected.testEvidence]
          : [],
      requestedModel,
      effectiveModel,
      sapContext: publicSapContext(selected.sapContext),
      limitations: []
    });
  }
  if (params.name === "fixlab_prepare_pull_request") {
    const repositoryPath = resolveRepository(repository);
    return textResult({
      repository: repositoryPath,
      execution: "blocked",
      status: "blocked",
      reason:
        "Pull-request preparation and publication require human authorization.",
      sourceModified: false
    });
  }
  if (params.name === "fixlab_discover_guidance") {
    const repositoryPath = resolveRepository(repository);
    const profilePath = join(
      repositoryPath,
      ".github",
      "fixlab",
      "repository-profile.json"
    );
    const profile = existsSync(profilePath)
      ? migrateProfile(JSON.parse(readFileSync(profilePath, "utf8")))
      : {};
    return textResult(resolveGuidance(repositoryPath, profile));
  }
  if (params.name === "fixlab_discover_repository") {
    return textResult(scanRepositoryCapabilities(resolveRepository(repository)));
  }
  if (params.name === "fixlab_get_repository_capabilities") {
    const repositoryPath = resolveRepository(repository);
    const profilePath = join(
      repositoryPath,
      ".github",
      "fixlab",
      "repository-profile.json"
    );
    if (!existsSync(profilePath)) {
      return textResult({
        repository: repositoryPath,
        profileReady: false,
        error: "repository profile is missing; run fixlab init"
      });
    }
    const rawProfile = JSON.parse(readFileSync(profilePath, "utf8"));
    const profile = migrateProfile(rawProfile);
    return textResult({
      repository: repositoryPath,
      profileReady: true,
      profilePath,
      schemaVersion: profile.schemaVersion,
      workspaceType: profile.workspaceType ?? "repository",
      provider: publicProviderMetadata(profile.provider),
      guidance: publicGuidanceSettings(repositoryPath, profile.guidance),
      ai: publicModelPreferences(profile.ai),
      componentCount: profile.components.length,
      components: profile.components,
      environments: profile.environments ?? [],
      profileRequiresMigration: rawProfile.schemaVersion !== 2
    });
  }
  if (params.name === "fixlab_inspect_repository") {
    return textResult(inspectRepository(repository));
  }
  if (params.name === "fixlab_validation_commands") {
    return textResult(validationCommands(repository));
  }
  if (params.name === "fixlab_dashboard_status" || params.name === "fixlab_dashboard_reply") {
    return textResult(await dashboardConversation(params.arguments ?? {}, params.name === "fixlab_dashboard_reply"));
  }
  if (params.name === "fixlab_dashboard_control") {
    const result = await dashboardControl(params.arguments ?? {});
    return textResult(result, params.arguments.operation === "validation-run" && result.result.status !== 0);
  }
  if (params.name === "fixlab_dashboard_audit") {
    const result = await dashboardAudit(params.arguments ?? {});
    return {
      content: [{
        type: "text",
        text: `${result.audit.events.length} retained SDK tool events; ${result.audit.dropped} older events omitted. Raw arguments/results are not retained. [View audit trail in dashboard](${result.dashboardUrl})`
      }],
      structuredContent: result
    };
  }
  throw new Error(`unknown tool: ${params.name ?? ""}`);
}

function response(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

function errorResponse(id, error) {
  process.stdout.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message: error instanceof Error ? error.message : String(error)
      }
    })}\n`
  );
}

async function handleMessage(message) {
  if (message.method === "initialize") {
    const mimeTypes = message.params?.capabilities?.extensions?.["io.modelcontextprotocol/ui"]?.mimeTypes;
    supportsApps = Array.isArray(mimeTypes) && mimeTypes.includes("text/html;profile=mcp-app");
    response(message.id, {
      protocolVersion,
      capabilities: {
        resources: { listChanged: false },
        tools: {
          listChanged: false
        }
      },
      serverInfo: {
        name: "fixlab",
        version: "0.6.1"
      }
    });
    return;
  }
  if (message.method === "ping") {
    response(message.id, {});
    return;
  }
  if (message.method === "tools/list") {
    response(message.id, { tools: supportsApps ? tools : tools.map((tool) => {
      const fallback = { ...tool };
      delete fallback._meta;
      return fallback;
    }) });
    return;
  }
  if (message.method === "resources/list") {
    response(message.id, { resources: [{
      uri: "ui://fixlab/job-audit", name: "FixLab job audit trail",
      mimeType: "text/html;profile=mcp-app"
    }] });
    return;
  }
  if (message.method === "resources/read") {
    if (message.params?.uri !== "ui://fixlab/job-audit") {
      throw new Error("Only the declared FixLab audit app resource can be read.");
    }
    response(message.id, { contents: [{
      uri: "ui://fixlab/job-audit", mimeType: "text/html;profile=mcp-app",
      text: readFileSync(new URL("./audit-app.html", import.meta.url), "utf8"),
      _meta: { ui: { prefersBorder: true, csp: {
        connectDomains: [], resourceDomains: [], frameDomains: []
      } } }
    }] });
    return;
  }
  if (message.method === "tools/call") {
    response(message.id, await toolCall(message.params));
    return;
  }
  if (message.id !== undefined) {
    throw new Error(`unsupported method: ${message.method ?? ""}`);
  }
}

const input = createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

input.on("line", async (line) => {
  if (!line.trim()) {
    return;
  }
  let message;
  try {
    message = JSON.parse(line);
    await handleMessage(message);
  } catch (error) {
    errorResponse(message?.id ?? null, error);
  }
});
