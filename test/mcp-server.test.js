import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { dashboardAudit, dashboardControl, dashboardConversation } from "../mcp/dashboard-client.js";
import { randomUUID } from "node:crypto";
import { auditToolEvent } from "../dashboard/execution-audit.js";
import { scanRepositoryCapabilities } from "../onboarding/onboarding-service.js";
import { configuredTestRunners } from "../dashboard/testing.js";

const server = fileURLToPath(new URL("../mcp/server.js", import.meta.url));

async function startServer() {
  const child = spawn(process.execPath, [server], {
    stdio: ["pipe", "pipe", "pipe"]
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const responses = [];
  lines.on("line", (line) => responses.push(JSON.parse(line)));

  async function request(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const response = responses.find((item) => item.id === message.id);
      if (response) {
        return response;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`MCP response timed out for ${message.method}`);
  }

  async function stop() {
    child.stdin.end();
    await once(child, "exit");
  }

  return { request, stop };
}

test("MCP server initializes and lists FixLab tools", async () => {
  const client = await startServer();
  try {
    const initialized = await client.request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "test", version: "1" }
      }
    });
    assert.equal(initialized.result.serverInfo.name, "fixlab");

    const listed = await client.request({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {}
    });
    assert.deepEqual(
      [...listed.result.tools.map((tool) => tool.name)].sort(),
      [
        "fixlab_discover_guidance",
        "fixlab_discover_repository",
        "fixlab_get_repository_capabilities",
        "fixlab_inspect_repository",
        "fixlab_validation_commands",
        "fixlab_investigate_issue",
        "fixlab_analyze_impact",
        "fixlab_generate_regression_plan",
        "fixlab_generate_tests",
        "fixlab_run_validation",
        "fixlab_validate_live_site",
        "fixlab_get_job_status",
        "fixlab_get_evidence_report",
        "fixlab_prepare_pull_request",
        "fixlab_dashboard_status",
        "fixlab_dashboard_reply",
        "fixlab_dashboard_control",
        "fixlab_dashboard_audit"
      ].sort()
    );
    for (const tool of listed.result.tools) {
      assert.equal(tool.annotations?.readOnlyHint,
        !["fixlab_dashboard_reply", "fixlab_dashboard_control"].includes(tool.name),
        tool.name);
    }
    assert.equal(listed.result.tools.at(-1)._meta, undefined, "text-only hosts get no UI metadata");
    await client.request({ jsonrpc: "2.0", id: 3, method: "initialize", params: {
      capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } }
    } });
    const apps = await client.request({ jsonrpc: "2.0", id: 4, method: "tools/list" });
    assert.equal(apps.result.tools.at(-1)._meta.ui.resourceUri, "ui://fixlab/job-audit");
    assert.deepEqual(apps.result.tools.find(tool => tool.name === "fixlab_dashboard_control")._meta.ui.visibility, ["model"]);
    const resource = await client.request({ jsonrpc: "2.0", id: 5, method: "resources/read",
      params: { uri: "ui://fixlab/job-audit" } });
    assert.equal(resource.result.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.deepEqual(resource.result.contents[0]._meta.ui.csp.connectDomains, []);
    const denied = await client.request({ jsonrpc: "2.0", id: 6, method: "resources/read",
      params: { uri: "file://private/state.json" } });
    assert.match(denied.error.message, /Only the declared/);
  } finally {
    await client.stop();
  }
});

test("MCP SAP metadata responses omit unsafe provider and job context", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-sap-"));
  const client = await startServer();
  try {
    const initialized = spawnSync("git", ["init", "--quiet"], { cwd: repository, windowsHide: true });
    assert.equal(initialized.status, 0);
    const profileDirectory = join(repository, ".github", "fixlab");
    const historyDirectory = join(repository, ".git", "fixlab");
    mkdirSync(profileDirectory, { recursive: true });
    mkdirSync(historyDirectory, { recursive: true });
    const profilePath = join(profileDirectory, "repository-profile.json");
    const fakeToken = ["sk", "-", "a".repeat(36)].join("");
    const writeProfile = (provider) => writeFileSync(profilePath, JSON.stringify({
      schemaVersion: 2, workspaceType: "hybrid", components: [], provider
    }));
    const request = (id, name) => client.request({ jsonrpc: "2.0", id, method: "tools/call",
      params: { name, arguments: { repository } } });
    writeProfile({ type: "approved-connection", connectionRef: "approved/QAS", custom: "not-exposed" });
    const safe = JSON.parse((await request(1, "fixlab_get_repository_capabilities")).result.content[0].text);
    assert.deepEqual(safe.provider, { type: "approved-connection", connectionRef: "approved/QAS", configured: true });
    writeProfile({ type: "approved-connection", secret: fakeToken });
    const unsafe = (await request(2, "fixlab_get_repository_capabilities")).result.content[0].text;
    assert.equal(JSON.parse(unsafe).provider, null);
    assert.doesNotMatch(unsafe, new RegExp(fakeToken, "u"));
    writeFileSync(join(historyDirectory, "dashboard-jobs.json"), JSON.stringify({
      jobs: [{ id: "synthetic", status: "completed", sapContext: { system: fakeToken } }]
    }));
    const evidence = (await request(3, "fixlab_get_evidence_report")).result.content[0].text;
    assert.equal(JSON.parse(evidence).sapContext, null);
    assert.doesNotMatch(evidence, new RegExp(fakeToken, "u"));
  } finally {
    await client.stop();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("MCP audit reads the exact historical job without posting, changing workspace or accepting raw output", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-audit-"));
  const instanceId = randomUUID();
  const jobId = randomUUID();
  const profileDirectory = join(repository, ".github", "fixlab");
  mkdirSync(profileDirectory, { recursive: true });
  const profilePath = join(profileDirectory, "repository-profile.json");
  writeFileSync(profilePath, JSON.stringify({ browserAutomation: { authentication: { statusPaths: [] } } }));
  const event = auditToolEvent({ type: "tool.execution_start", data: {
    toolCallId: "historical-source", toolName: "read_file", arguments: { path: "src/example.js" }
  } }, repository);
  let raw = false;
  const methods = [];
  const dashboard = createServer((request, response) => {
    methods.push(request.method);
    response.setHeader("Content-Type", "application/json");
    if (request.url.startsWith("/api/job/audit")) {
      const query = new URL(request.url, "http://localhost").searchParams;
      assert.equal(query.get("instanceId"), instanceId);
      assert.equal(query.get("jobId"), jobId);
      response.end(JSON.stringify({ instanceId, jobId, repository,
        events: raw ? [{ rawResult: "private-result-sentinel" }] : [event],
        dropped: 0, notice: "untrusted notice is not propagated" }));
    } else {
      response.end(JSON.stringify({ repository, instanceId, job: { id: randomUUID(), status: "running" },
        question: null, workspaceReview: null }));
    }
  });
  dashboard.listen(0, "127.0.0.1");
  await once(dashboard, "listening");
  const client = await startServer();
  const args = { repository, port: dashboard.address().port, instanceId, jobId };
  try {
    const result = await client.request({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "fixlab_dashboard_audit", arguments: args } });
    assert.equal(result.result.structuredContent.selection.jobId, jobId);
    assert.doesNotMatch(JSON.stringify(result.result), /untrusted notice/);
    assert.match(JSON.stringify(result.result), /example\.js/);
    mkdirSync(join(repository, "src"));
    symlinkSync(join(repository, "src"), join(repository, "state-alias"), process.platform === "win32" ? "junction" : "dir");
    writeFileSync(profilePath, JSON.stringify({ browserAutomation: { authentication: { statusPaths: ["state-alias/example.js"] } } }));
    const protectedResult = await dashboardAudit(args);
    assert.equal(protectedResult.audit.events.length, 1);
    assert.deepEqual(protectedResult.audit.events[0].paths, []);
    await assert.rejects(dashboardAudit({ ...args, instanceId: randomUUID() }), /instance changed/);
    raw = true;
    await assert.rejects(dashboardAudit(args), /unsafe execution audit/);
    assert.ok(methods.every(method => method === "GET"));
  } finally {
    await client.stop();
    dashboard.closeAllConnections();
    await new Promise(resolve => dashboard.close(resolve));
    rmSync(repository, { recursive: true, force: true });
  }
});

test("MCP server reports repository profile readiness", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-"));
  const profileDirectory = join(repository, ".github", "fixlab");
  mkdirSync(profileDirectory, { recursive: true });
  writeFileSync(
    join(profileDirectory, "repository-profile.json"),
    JSON.stringify({
      name: "Example",
      applications: { frontend: {} },
      environments: { DEV: {} },
      browserAutomation: {}
    })
  );

  const client = await startServer();
  try {
    const response = await client.request({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "fixlab_inspect_repository",
        arguments: { repository }
      }
    });

    const result = JSON.parse(response.result.content[0].text);
    assert.equal(result.profileReady, true);
    assert.equal(result.name, "Example");
    assert.deepEqual(result.applicationNames, ["frontend"]);
  } finally {
    await client.stop();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("MCP recovery waits past the short response deadline without replaying accepted requests", async t => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-recovery-"));
  const state = { repository, controlProtocol: 1, instanceId: "instance-a",
    job: { id: "job-a", status: "blocked" }, question: null, workspaceReview: null };
  let onPost;
  let postCount = 0;
  const dashboard = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.method === "POST") {
      postCount += 1;
      onPost(response);
    } else {
      response.end(JSON.stringify(state));
    }
  });
  dashboard.listen(0, "127.0.0.1");
  await once(dashboard, "listening");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const args = { repository, port: dashboard.address().port,
    instanceId: state.instanceId, jobId: state.job.id, confirmed: true };
  try {
    for (const action of ["continue", "retry", "job-resume", "job-restart", "comment", "retry-expired"]) {
      const arrived = new Promise(resolve => { onPost = resolve; });
      postCount = 0;
      let settled = false;
      const pending = (action.startsWith("job-")
        ? dashboardControl({ ...args, operation: action, parameters: {} })
        : dashboardConversation({ ...args, action: action === "retry-expired" ? "retry" : action,
          details: "Reviewed recovery answer." }, true))
        .then(result => ({ result }), error => ({ error }))
        .then(outcome => { settled = true; return outcome; });
      const response = await arrived;
      t.mock.timers.tick(action === "retry-expired" ? 7260001 : 10001);
      await new Promise(resolve => setImmediate(resolve));
      if (action === "comment" || action === "retry-expired") {
        assert.equal(settled, true, `${action} must retain its bounded deadline`);
        const outcome = await pending;
        assert.match(outcome.error.message, /timed out/);
      } else {
        assert.equal(settled, false, `${action} must wait for accepted preparation`);
        response.end(JSON.stringify(state));
        const outcome = await pending;
        assert.equal(outcome.error, undefined, outcome.error?.message);
        assert.equal((outcome.result.state ?? outcome.result).job.id, state.job.id);
      }
      assert.equal(postCount, 1, `${action} must never replay the POST`);
    }
  } finally {
    t.mock.timers.reset();
    dashboard.closeAllConnections();
    await new Promise(resolve => dashboard.close(resolve));
    rmSync(repository, { recursive: true, force: true });
  }
});

test("MCP dashboard bridge is asynchronous, explicit and bound to repository, instance and job", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-dashboard-"));
  const state = { repository, controlProtocol: 1, instanceId: "instance-a", job: { id: "job-a", status: "blocked" }, question: null, workspaceReview: null };
  let replyCount = 0;
  let received;
  const dashboard = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.method === "POST") {
      let body = "";
      for await (const chunk of request) {
        body += chunk;
      }
      received = JSON.parse(body);
      replyCount += 1;
    }
    response.end(JSON.stringify(state));
  });
  dashboard.listen(0, "127.0.0.1");
  await once(dashboard, "listening");
  const client = await startServer();
  let id = 10;
  const call = (name, args) => client.request({
    jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args }
  });
  const args = { repository, port: dashboard.address().port };
  try {
    const status = await call("fixlab_dashboard_status", args);
    assert.equal(JSON.parse(status.result.content[0].text).instanceId, state.instanceId);
    for (const bad of [
      { confirmed: false, instanceId: state.instanceId, jobId: state.job.id },
      { confirmed: true, instanceId: "old-instance", jobId: state.job.id },
      { confirmed: true, instanceId: state.instanceId, jobId: "old-job" }
    ]) {
      const rejected = await call("fixlab_dashboard_reply", {
        ...args, action: "continue", details: "Continue scoped checks.", ...bad
      });
      assert.match(rejected.error.message, /explicit answer|current dashboard/);
    }
    assert.equal(replyCount, 0);
    const answer = await call("fixlab_dashboard_reply", {
      ...args, ...state, jobId: state.job.id, confirmed: true,
      action: "continue", details: "Run scoped tests; defer full regression.", validationIntent: "scoped"
    });
    assert.equal(answer.result.isError, false);
    assert.equal(replyCount, 1);
    assert.equal(received.validationIntent, "scoped");
    assert.equal(received.jobId, state.job.id);
    state.job.status = "running";
    state.question = {
      kind: "runtime-question", requestId: "question-a", responseChannel: "conversation",
      message: "Which test scope?", choices: ["Focused"], actions: ["answer"]
    };
    const answered = await call("fixlab_dashboard_reply", {
      ...args, instanceId: state.instanceId, jobId: state.job.id, confirmed: true,
      action: "answer", requestId: "question-a", details: "Focused"
    });
    assert.equal(answered.result.isError, false);
    assert.equal(received.requestId, "question-a");
    assert.equal(received.action, "answer");
    const beforeStale = replyCount;
    for (const change of [
      { requestId: "old-question" }, { validationIntent: "scoped" }, { reviewedWorkspace: {} }
    ]) {
      const rejected = await call("fixlab_dashboard_reply", {
        ...args, instanceId: state.instanceId, jobId: state.job.id, confirmed: true,
        action: "answer", requestId: "question-a", details: "Focused", ...change
      });
      assert.match(rejected.error.message, /request ID/);
    }
    state.question = { kind: "runtime-input", requestId: "permission-a", responseChannel: "dashboard", actions: [] };
    const permission = await call("fixlab_dashboard_reply", {
      ...args, instanceId: state.instanceId, jobId: state.job.id, confirmed: true,
      action: "answer", requestId: "permission-a", details: "Allow"
    });
    assert.match(permission.error.message, /permissions.*dashboard/);
    assert.equal(replyCount, beforeStale);
    state.question = null;
    const controlled = await call("fixlab_dashboard_control", {
      ...args, instanceId: state.instanceId, jobId: state.job.id, confirmed: true,
      operation: "permission-review",
      parameters: { jobId: state.job.id, requestId: "request-a", directory: repository, action: "approve-directory" }
    });
    assert.equal(controlled.result.isError, false);
    assert.equal(JSON.parse(controlled.result.content[0].text).operation, "permission-review");
    assert.equal(received.action, "review-directory", "a review cannot be changed into an approval");
    state.controlProtocol = 0;
    const incompatible = await call("fixlab_dashboard_control", {
      ...args, instanceId: state.instanceId, jobId: state.job.id, confirmed: true,
      operation: "frontend-stop", parameters: {}
    });
    assert.match(incompatible.error.message, /Update the FixLab dashboard/);
    state.controlProtocol = 1;
    const wrong = await call("fixlab_dashboard_status", { ...args, port: 0 });
    assert.match(wrong.error.message, /loopback dashboard port/);
    const invalid = await call("fixlab_dashboard_status", { ...args, port: "http://example.test" });
    assert.match(invalid.error.message, /loopback dashboard port/);
    state.repository = tmpdir();
    const mismatch = await call("fixlab_dashboard_status", args);
    assert.match(mismatch.error.message, /repository mismatch/);
  } finally {
    await client.stop();
    await new Promise((resolve) => dashboard.close(resolve));
    rmSync(repository, { recursive: true, force: true });
  }
});

test("MCP dashboard bridge rejects oversized, malformed and redirect responses without following them", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-response-"));
  let mode = "large";
  const dashboard = createServer((_request, response) => {
    if (mode === "redirect") {
      response.writeHead(302, { Location: "http://example.test" });
      response.end(JSON.stringify({ error: "redirect refused" }));
    } else {
      response.end(mode === "large" ? "x".repeat(129 * 1024) : "{invalid");
    }
  });
  dashboard.listen(0, "127.0.0.1");
  await once(dashboard, "listening");
  const client = await startServer();
  try {
    for (const [index, value] of ["large", "malformed", "redirect"].entries()) {
      mode = value;
      const result = await client.request({
        jsonrpc: "2.0", id: index + 30, method: "tools/call",
        params: { name: "fixlab_dashboard_status", arguments: { repository, port: dashboard.address().port } }
      });
      assert.ok(result.error, `${value} must not produce success-shaped status`);
    }
  } finally {
    await client.stop();
    await new Promise((resolve) => dashboard.close(resolve));
    rmSync(repository, { recursive: true, force: true });
  }
});

test("MCP status and evidence use the linked worktree history and saved model", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-main-"));
  const linked = join(tmpdir(), "fixlab-mcp-linked-" + randomUUID());
  let client;
  try {
    const runGit = (cwd, args) => {
      const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    runGit(repository, ["init", "--quiet"]);
    runGit(repository, ["config", "user.email", "fixlab-test@example.test"]);
    runGit(repository, ["config", "user.name", "FixLab test"]);
    runGit(repository, ["commit", "--allow-empty", "--quiet", "-m", "init"]);
    runGit(repository, ["worktree", "add", "--quiet", "-b", "test-worktree", linked]);
    const mainHistory = join(repository, ".git", "fixlab");
    const worktreeGitDirectory = runGit(linked, ["rev-parse", "--absolute-git-dir"]);
    const worktreeHistory = join(worktreeGitDirectory, "fixlab");
    mkdirSync(mainHistory, { recursive: true });
    mkdirSync(worktreeHistory, { recursive: true });
    writeFileSync(join(mainHistory, "dashboard-jobs.json"), JSON.stringify({ jobs: [
      { id: "main-job", status: "completed", model: "wrong-checkout-model" }
    ] }));
    writeFileSync(join(worktreeHistory, "dashboard-jobs.json"), JSON.stringify({ jobs: [
      { id: "linked-job", status: "completed", model: "saved-model" },
      { id: "unknown-model-job", status: "completed" }
    ] }));
    client = await startServer();
    const call = (id, name, jobId) => client.request({ jsonrpc: "2.0", id, method: "tools/call",
      params: { name, arguments: { repository: linked, jobId } } });
    for (const [index, name] of ["fixlab_get_job_status", "fixlab_get_evidence_report"].entries()) {
      const result = await call(index + 1, name, "linked-job");
      const body = JSON.parse(result.result.content[0].text);
      assert.equal(body.requestedModel, "saved-model");
      assert.equal(body.effectiveModel, "saved-model");
    }
    const unknown = await call(3, "fixlab_get_job_status", "unknown-model-job");
    const body = JSON.parse(unknown.result.content[0].text);
    assert.equal(body.effectiveModel, null);
    assert.equal(body.requestedModel, "default");
    const wrongCheckout = await call(4, "fixlab_get_job_status", "main-job");
    assert.equal(JSON.parse(wrongCheckout.result.content[0].text).status, "not-found");
  } finally {
    if (client) { await client.stop(); }
    rmSync(linked, { recursive: true, force: true });
    rmSync(repository, { recursive: true, force: true });
  }
});

test("MCP profile capabilities expose only credential-free model and guidance metadata", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-profile-public-"));
  const profileDirectory = join(repository, ".github", "fixlab");
  mkdirSync(profileDirectory, { recursive: true });
  const modelSecret = "sk-" + "a".repeat(36);
  const urlSecret = "synthetic-url-credential";
  writeFileSync(join(profileDirectory, "repository-profile.json"), JSON.stringify({
    schemaVersion: 2,
    components: [],
    ai: { defaultModel: modelSecret, apiKey: urlSecret,
      taskModels: { browserValidation: "safe-model", apiKey: urlSecret } },
    guidance: { discoverLocalInstructions: false, discoverInstalledSkills: false,
      secret: urlSecret,
      externalSkillSources: [
        { url: "https://user:" + urlSecret + "@guide.example.test/docs", revision: "v1", approved: false },
        { url: "https://guide.example.test/docs?access_token=" + urlSecret, revision: "v1", approved: true },
        { url: "https://guide.example.test/safe", revision: "v1", approved: false, apiKey: urlSecret }
      ] }
  }));
  const client = await startServer();
  try {
    const response = await client.request({ jsonrpc: "2.0", id: 8, method: "tools/call",
      params: { name: "fixlab_get_repository_capabilities", arguments: { repository } } });
    const serialized = response.result.content[0].text;
    const body = JSON.parse(serialized);
    assert.equal(body.ai.defaultModel, null);
    assert.deepEqual(body.ai.taskModels, { browserValidation: "safe-model" });
    assert.deepEqual(body.guidance.externalSkillSources, [
      { url: "https://guide.example.test/safe", revision: "v1", approved: false }
    ]);
    assert.doesNotMatch(serialized, new RegExp(urlSecret, "u"));
    assert.doesNotMatch(serialized, new RegExp(modelSecret, "u"));
  } finally {
    await client.stop();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("onboarding maps root manifests to the repository root and root components affect descendants", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-root-components-"));
  const profileDirectory = join(repository, ".github", "fixlab");
  mkdirSync(profileDirectory, { recursive: true });
  writeFileSync(join(repository, "pyproject.toml"), "[project]\nname = 'sample'\n");
  writeFileSync(join(profileDirectory, "repository-profile.json"), JSON.stringify({
    schemaVersion: 2,
    components: [{ id: "root", path: "." }]
  }));
  const discovery = scanRepositoryCapabilities(repository);
  assert.deepEqual(discovery.components, [{ id: "python-1", technology: "python", path: "." }]);
  const client = await startServer();
  try {
    const impact = await client.request({ jsonrpc: "2.0", id: 9, method: "tools/call",
      params: { name: "fixlab_analyze_impact", arguments: { repository, changedPaths: ["src/App.tsx"] } } });
    assert.deepEqual(JSON.parse(impact.result.content[0].text).affectedComponents.map(({ id }) => id), ["root"]);
  } finally {
    await client.stop();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("onboarding suggests usable test runners for each stack only with evidence", () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-multi-stack-"));
  const files = {
    "api/pyproject.toml": "[project.optional-dependencies]\ntest = ['pytest']\n",
    "lib/pyproject.toml": "[project]\nname = 'untested'\n",
    "java/pom.xml": "<project/>",
    "java/module/pom.xml": "<project/>",
    "android/build.gradle.kts": "",
    "go/go.mod": "module sample\n",
    "rust/Cargo.toml": "[package]\n",
    "native/CMakeLists.txt": "enable_testing()\n",
    "tool/CMakeLists.txt": "project(tool)\n",
    "web/package.json": JSON.stringify({ scripts: { test: "echo \"Error: no test specified\"" } })
  };
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(repository, path, ".."), { recursive: true });
      writeFileSync(join(repository, path), content);
    }
    const { suggestedTestRunners } = scanRepositoryCapabilities(repository);
    assert.deepEqual(suggestedTestRunners.map(({ id, workingDirectory }) => `${id}:${workingDirectory}`).sort(),
      ["cpp:native", "go:go", "gradle:android", "maven:java", "python:api", "rust:rust"]);
    assert.equal(configuredTestRunners({ testing: { runners: suggestedTestRunners } }, repository).length, 6);
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

test("MCP guidance discovery uses local instructions and no external default", async () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-guidance-"));
  const instructionDirectory = join(repository, ".github");
  mkdirSync(instructionDirectory, { recursive: true });
  writeFileSync(
    join(instructionDirectory, "copilot-instructions.md"),
    "Follow repository policy"
  );
  const client = await startServer();
  try {
    const response = await client.request({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "fixlab_discover_guidance",
        arguments: { repository }
      }
    });

    await test("MCP bounded tools are read-only and never publish or execute", async () => {
      const repository = mkdtempSync(join(tmpdir(), "fixlab-mcp-bounded-"));
      const profileDirectory = join(repository, ".github", "fixlab");
      mkdirSync(profileDirectory, { recursive: true });
      writeFileSync(
        join(profileDirectory, "repository-profile.json"),
        JSON.stringify({
          name: "Example",
          components: [
            { id: "frontend", name: "frontend", paths: ["src"] }
          ],
          applications: {},
          environments: [],
          browserAutomation: {}
        })
      );
      const client = await startServer();
      try {
        const impact = await client.request({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "fixlab_analyze_impact",
            arguments: { repository, changedPaths: ["src/App.tsx"] }
          }
        });
        const impactResult = JSON.parse(impact.result.content[0].text);
        assert.deepEqual(
          impactResult.affectedComponents.map((component) => component.id),
          ["frontend"]
        );

        const live = await client.request({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: {
            name: "fixlab_validate_live_site",
            arguments: { repository, environment: "SIT" }
          }
        });
        const liveResult = JSON.parse(live.result.content[0].text);
        assert.equal(liveResult.status, "blocked");

        const pr = await client.request({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: {
            name: "fixlab_prepare_pull_request",
            arguments: { repository }
          }
        });
        const prResult = JSON.parse(pr.result.content[0].text);
        assert.equal(prResult.sourceModified, false);
        assert.equal(prResult.status, "blocked");
      } finally {
        await client.stop();
        rmSync(repository, { recursive: true, force: true });
      }
    });
    const result = JSON.parse(response.result.content[0].text);
    assert.equal(result.allowGenericGuidance, true);
    assert.equal(
      result.sources.some(
        (source) => source.source === ".github/copilot-instructions.md"
      ),
      true
    );
  } finally {
    await client.stop();
    rmSync(repository, { recursive: true, force: true });
  }
});
