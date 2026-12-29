import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  buildAgencyInvocation,
  buildCopilotInvocation,
  buildJobPrompt,
  createCacheContext,
  createDashboardServer,
  createProcessCompletion,
  terminateOwnedExecutor,
  recoverInterruptedDashboardJob,
  resolveContainedPath,
  FIXLAB_STAGES,
  inspectRepository,
  MAX_JOB_ACTIVITY_ENTRIES,
  MAX_CACHE_BYTES,
  MAX_CACHE_ENTRIES,
  MAX_JOB_LOG_ENTRIES
} from "../dashboard/server.js";
import {
  configuredTestRunners,
  normalizeTestingInput
} from "../dashboard/testing.js";
import { removeArtifactDirectory, resolveArtifactRoot, storeScreenshots } from "../dashboard/intake.js";
import { configuredBrowserTargets, configuredBrowserWriteScopes, updateBrowserSettings } from "../dashboard/browser-targets.js";
import { jobSummarySections, summaryText } from "../dashboard/public/job-summary.js";
import { createJobWordDocument, createTestCaseWorkbook, relatedJobLinks, safeJobLink } from "../dashboard/public/office-documents.js";

const packageRoot = new URL("..", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1"
);

function stagePrompt(prompt) {
  return [
    prompt,
    ...[...prompt.matchAll(/^(?:review|testing|pr): (".*")$/gmu)].map(
      (match) => readFileSync(JSON.parse(match[1]), "utf8")
    )
  ].join("\n");
}

test("job summaries preserve recorded failures and missing RCA without inventing evidence", () => {
  const job = {
    id: "summary-job", status: "blocked", request: "Investigate the empty panel.",
    stages: {
      diagnosis: { status: "passed", message: "" },
      fix: { status: "skipped", message: "No implementation was made." },
      "live-test": { status: "blocked", message: "The sign-in prerequisite is missing." }
    },
    testEvidence: { reported: false, scenario: "Unverified scenario sentinel", source: "synthetic-intercepted" },
    error: "Authorization: Bearer synthetic-summary-credential"
  };
  const result = jobSummarySections(job, FIXLAB_STAGES).flatMap((section) => section.lines).join("\n");
  assert.match(result, /diagnosis: passed - Not recorded/);
  assert.match(result, /fix: skipped - No implementation was made/);
  assert.match(result, /live-test: blocked - The sign-in prerequisite is missing/);
  assert.match(result, /Scenario: Not verified/);
  assert.match(result, /Recorded error: \[Sensitive detail omitted\]/);
  assert.doesNotMatch(result, /Unverified scenario sentinel|synthetic-summary-credential/);
  assert.equal(summaryText("Read https://private.example.test/diagnostic"), "Read [Link omitted]");
  for (const value of ["X-API-Key: synthetic-value", "api_key=synthetic-value", "API KEY: synthetic-value"]) {
    assert.equal(summaryText(value), "[Sensitive detail omitted]");
  }
});

test("job documents include only recorded evidence and validated work-item links", async () => {
  const job = {
    id: "job-1", status: "blocked", request: "Investigate the empty panel.",
    stages: { diagnosis: { status: "passed", message: "Recorded analysis" }, fix: { status: "blocked", message: "No changes recorded" } },
    testEvidence: { reported: false, scenario: "Unverified scenario", source: "synthetic-intercepted" },
    workItem: { id: 42, webUrl: "https://dev.azure.com/example/project/_workitems/edit/42" },
    pullRequestLinks: ["https://github.com/example/project/pull/12", "https://evil.example/pull/12?token=secret"]
  };
  assert.equal(relatedJobLinks(job).length, 2);
  assert.equal(safeJobLink("https://github.com/example/project/pull/12?token=secret", "pr"), "");
  const contents = async (blob) => {
    const bytes = Buffer.from(await blob.arrayBuffer());
    const files = {};
    for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
      const length = bytes.readUInt32LE(offset + 18);
      const nameLength = bytes.readUInt16LE(offset + 26);
      const extraLength = bytes.readUInt16LE(offset + 28);
      const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString();
      const start = offset + 30 + nameLength + extraLength;
      files[name] = bytes.subarray(start, start + length).toString();
      offset = start + length;
    }
    return files;
  };
  const word = await contents(createJobWordDocument(job, FIXLAB_STAGES, "spec"));
  assert.match(word["word/document.xml"], /Technical specification draft/);
  assert.match(word["word/document.xml"], /Recorded analysis/);
  assert.match(word["word/document.xml"], /not stored/);
  assert.doesNotMatch(word["word/document.xml"], /Unverified scenario|evil\.example/);
  assert.match(word["word/_rels/document.xml.rels"], /github\.com\/example\/project\/pull\/12/);
  const excel = await contents(createTestCaseWorkbook(job));
  assert.match(excel["xl/worksheets/sheet1.xml"], /No scenario recorded/);
  assert.match(excel["xl/worksheets/sheet1.xml"], /not a test result/);
  assert.doesNotMatch(excel["xl/worksheets/sheet1.xml"], /Unverified scenario|<f>/);
});

test("Agency executor keeps long prompts out of process arguments", () => {
  const prompt = `Fix this batch:\n${"x".repeat(40000)}`;
  const invocation = buildAgencyInvocation({
    packageRoot: "C:\\FixLab",
    prompt,
    sessionId: "11111111-1111-4111-8111-111111111111"
  });

  assert.equal(invocation.input, prompt);
  assert.equal(invocation.args.includes(prompt), false);
  assert.equal(invocation.args.includes("--interactive"), false);
  assert.deepEqual(invocation.args.slice(0, 5), [
    "copilot",
    "--plugin-dir",
    "C:\\FixLab",
    "--agent",
    "fixlab:fixlab"
  ]);
  assert.deepEqual(invocation.args.slice(-2), [
    "--session-id",
    "11111111-1111-4111-8111-111111111111"
  ]);

  const resumed = buildAgencyInvocation({
    packageRoot: "C:\\FixLab",
    prompt,
    sessionId: "11111111-1111-4111-8111-111111111111",
    resume: true
  });
  assert.equal(resumed.args.includes("--session-id"), false);
  assert.equal(
    resumed.args.at(-1),
    "--resume=11111111-1111-4111-8111-111111111111"
  );
});

test("executor completion settles after process exit when inherited pipes remain open", async () => {
  const child = new EventEmitter();
  const output = [];
  const completion = createProcessCompletion(
    child,
    (stream, text) => output.push({ stream, text }),
    5
  );

  child.emit("exit", 0, null);

  assert.deepEqual(await completion, { code: 0, signal: null });
  assert.deepEqual(output, []);
});

test("owned POSIX executor termination waits for the process group, not just its leader", async () => {
  for (const groupExitsEarly of [false, true]) {
    const child = Object.assign(new EventEmitter(), { pid: 12345, exitCode: null, signalCode: null });
    const signals = [];
    let alive = true;
    let settled = false;
    const termination = terminateOwnedExecutor(child, {
      platform: "linux", graceMs: 50, pollMs: 2,
      kill: (pid, signal) => {
        assert.equal(pid, -12345);
        if (signal === 0 && !alive) { throw Object.assign(new Error("gone"), { code: "ESRCH" }); }
        if (signal !== 0) { signals.push(signal); }
        if (signal === "SIGKILL") { alive = false; }
      }
    });
    termination.then(() => { settled = true; });
    child.signalCode = "SIGTERM";
    child.emit("exit", null, "SIGTERM");
    assert.equal(settled, false);
    if (groupExitsEarly) { alive = false; }
    await termination;
    assert.deepEqual(signals, groupExitsEarly ? ["SIGTERM"] : ["SIGTERM", "SIGKILL"]);
  }
});

test("direct Copilot executor preserves stdin sessions and resume", () => {
  const prompt = `Validate this batch:\n${"x".repeat(40000)}`;
  const invocation = buildCopilotInvocation({
    packageRoot: "C:\\FixLab",
    prompt,
    sessionId: "22222222-2222-4222-8222-222222222222"
  });

  assert.equal(invocation.input, prompt);
  assert.equal(invocation.args.includes(prompt), false);
  assert.deepEqual(invocation.args.slice(0, 4), [
    "--plugin-dir",
    "C:\\FixLab",
    "--agent",
    "fixlab:fixlab"
  ]);
  assert.equal(invocation.args.includes("--autopilot"), true);
  assert.deepEqual(invocation.args.slice(-2), [
    "--session-id",
    "22222222-2222-4222-8222-222222222222"
  ]);

  const resumed = buildCopilotInvocation({
    packageRoot: "C:\\FixLab",
    prompt,
    sessionId: "22222222-2222-4222-8222-222222222222",
    resume: true
  });
  assert.equal(resumed.args.includes("--session-id"), false);
  assert.equal(
    resumed.args.at(-1),
    "--resume=22222222-2222-4222-8222-222222222222"
  );
});

test("owned executor termination stops its real child process tree", async () => {
  const child = spawn(process.execPath, ["-e", `
    const { spawn } = require("node:child_process");
    const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    process.on("SIGTERM", () => {});
    descendant.once("exit", () => process.exit(0));
    process.send({ descendant: descendant.pid });
    setInterval(() => {}, 1000);
  `], {
    detached: process.platform !== "win32",
    stdio: ["ignore", "ignore", "ignore", "ipc"]
  });
  let descendantPid;
  const completion = createProcessCompletion(child, () => {});
  try {
    const [ready] = await once(child, "message", { signal: AbortSignal.timeout(5000) });
    descendantPid = ready.descendant;
    const termination = terminateOwnedExecutor(child);
    await Promise.all([completion, termination]);
    assert.throws(() => process.kill(descendantPid, 0), { code: "ESRCH" });
    assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); }
    if (descendantPid) {
      try { process.kill(descendantPid, "SIGKILL"); }
      catch (error) { if (error.code !== "ESRCH") { throw error; } }
    }
  }
});

async function availablePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve()))
  );
  return port;
}

function createRepository() {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-dashboard-"));
  const profileDirectory = join(repository, ".github", "fixlab");
  mkdirSync(profileDirectory, { recursive: true });
  writeFileSync(
    join(profileDirectory, "repository-profile.json"),
    JSON.stringify(validProfile())
  );
  return repository;
}

function validProfile(overrides = {}) {
  return {
    name: "Dashboard test repository",
    applications: {
      frontend: {
        workingDirectory: ".",
        command: "npm start",
        port: 3000,
        healthUrl: "http://127.0.0.1:3000"
      }
    },
    browserAutomation: {
      workingDirectory: ".",
      package: "@playwright/test",
      browser: "chromium",
      testCommand: "npm run test:e2e",
      testSynthesis: {
        enabled: true,
        defaultDataSource: "synthetic-intercepted",
        mutationMode: "intercepted",
        requireScenarioEvidence: true
      },
      authentication: {
        required: false,
        command: "",
        statusPaths: []
      },
      dataSafety: {
        policy: "Use mocked data and intercept mutations.",
        productionAllowed: false
      }
    },
    environments: ["local", "dev", "sit"],
    pullRequests: {
      defaultTargetBranch: "develop",
      requireConfirmation: true,
      branchNaming: {
        userId: "fixlab-test",
        prefixTemplate: "users/{userId}"
      }
    },
    ...overrides
  };
}

test("dashboard readiness blocks an incomplete live-test profile", () => {
  const repository = createRepository();
  const profilePath = join(
    repository,
    ".github",
    "fixlab",
    "repository-profile.json"
  );

  try {
    const profile = validProfile();
    delete profile.browserAutomation.testCommand;
    writeFileSync(profilePath, JSON.stringify(profile));

    const readiness = inspectRepository(repository);

    assert.equal(readiness.repositoryReady, true);
    assert.equal(readiness.profileReady, false);
    assert.match(readiness.error, /live-test profile is incomplete/);
    assert.match(readiness.error, /browserAutomation\.testCommand/);
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard readiness validates configured test synthesis", () => {
  const repository = createRepository();
  const profilePath = join(
    repository,
    ".github",
    "fixlab",
    "repository-profile.json"
  );

  try {
    const profile = validProfile();
    profile.browserAutomation.testSynthesis.mutationMode = "external-write";
    writeFileSync(profilePath, JSON.stringify(profile));

    const readiness = inspectRepository(repository);

    assert.equal(readiness.profileReady, false);
    assert.match(
      readiness.error,
      /browserAutomation\.testSynthesis\.mutationMode/
    );
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard readiness requires an explicit test synthesis contract", () => {
  const repository = createRepository();
  const profilePath = join(
    repository,
    ".github",
    "fixlab",
    "repository-profile.json"
  );

  try {
    const profile = validProfile();
    delete profile.browserAutomation.testSynthesis;
    writeFileSync(profilePath, JSON.stringify(profile));

    const readiness = inspectRepository(repository);

    assert.equal(readiness.profileReady, false);
    assert.match(readiness.error, /browserAutomation\.testSynthesis/);
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard readiness validates the agent idle timeout", () => {
  const repository = createRepository();
  const profilePath = join(
    repository,
    ".github",
    "fixlab",
    "repository-profile.json"
  );

  try {
    const profile = validProfile({
      validation: { agentIdleTimeoutMinutes: 0 }
    });
    writeFileSync(profilePath, JSON.stringify(profile));

    const readiness = inspectRepository(repository);

    assert.equal(readiness.profileReady, false);
    assert.match(
      readiness.error,
      /validation\.agentIdleTimeoutMinutes/
    );
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

function git(repository, args) {
  const result = spawnSync("git", args, {
    cwd: repository,
    encoding: "utf8",
    shell: false
  });
  assert.equal(result.status, 0, result.stderr);
}

function createGitRepository() {
  const repository = createRepository();
  git(repository, ["init", "--quiet"]);
  git(repository, ["config", "user.email", "fixlab@example.invalid"]);
  git(repository, ["config", "user.name", "FixLab Test"]);
  writeFileSync(join(repository, "tracked.txt"), "initial\n");
  git(repository, ["add", "."]);
  git(repository, ["commit", "--quiet", "-m", "Initial state"]);
  return repository;
}

async function startDashboard(
  repository,
  executor,
  workItemLoader,
  options = {}
) {
  const effectiveExecutor =
    options.autoTestEvidence === false
      ? executor
      : (input) => {
          let reported = false;
          return executor({
            ...input,
            onOutput(stream, text) {
              if (/FIXLAB_TEST\|/u.test(text)) {
                reported = true;
              }
              if (
                !reported &&
                /FIXLAB_STAGE\|live-test\|passed\|/u.test(text)
              ) {
                input.onOutput(
                  "stdout",
                  "FIXLAB_TEST|synthetic-intercepted|intercepted|Test harness scenario evidence.\n"
                );
                reported = true;
              }
              input.onOutput(stream, text);
            }
          });
        };
  const pendingExits = new Set();
  const trackedExecutor = (input) => {
    const handle = effectiveExecutor(input);
    let exit;
    const stopped = new Promise((resolve) => { exit = resolve; });
    pendingExits.add(exit);
    return {
      ...handle,
      terminate: handle.terminate ?? handle.stop ?? (() => {}),
      completion: Promise.race([handle.completion, stopped]).finally(() => pendingExits.delete(exit))
    };
  };
  const dashboard = createDashboardServer({
    repository,
    packageRoot,
    executor: trackedExecutor,
    ...Object.fromEntries(
      Object.entries(options).filter(([name]) => !["autoTestEvidence", "autoExitOnClose"].includes(name))
    ),
    ...(workItemLoader ? { workItemLoader } : {})
  });
  const address = await dashboard.listen({ port: await availablePort() });
  return {
    dashboard: {
      ...dashboard,
      async close() {
        const closing = dashboard.close();
        if (options.autoExitOnClose !== false) {
          for (const exit of pendingExits) { exit({ code: null, signal: "SIGTERM" }); }
        }
        await closing;
      }
    },
    url: address.url
  };
}

async function jsonRequest(url, path, options) {
  const response = await fetch(`${url}${path}`, options);
  return { response, body: await response.json() };
}

function postJson(url, path, body) {
  return jsonRequest(url, path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
}

function controlledExecutor() {
  const runs = [];
  return {
    runs,
    execute(input) {
      const run = { ...input, terminated: 0 };
      runs.push(run);
      return {
        completion: new Promise((resolve) => { run.complete = resolve; }),
        terminate() {
          run.terminated += 1;
          if (run.stopError) { throw new Error(run.stopError); }
        }
      };
    }
  };
}

test("job controls hold active and queued jobs, resume their session, end safely, and restart independently", async () => {
  const repository = createRepository();
  const { runs, execute } = controlledExecutor();
  const { dashboard, url } = await startDashboard(repository, execute);
  try {
    const first = await postJson(url, "/api/jobs", { request: "First lifecycle job", mode: "validate-only" });
    const firstId = first.body.job.id;
    const evidenceDirectory = join(repository, "test-results");
    mkdirSync(evidenceDirectory);
    writeFileSync(join(evidenceDirectory, "first.png"), Buffer.from("synthetic image"));
    runs[0].onOutput("stdout", "FIXLAB_STAGE|intake|passed|Recorded intake.\nFIXLAB_STAGE|diagnosis|running|Inspecting.\n");
    const second = await postJson(url, "/api/jobs", { request: "Second lifecycle job", mode: "validate-only", baseBranch: "develop" });
    const secondId = second.body.queuedJob.id;
    const heldQueued = await postJson(url, "/api/jobs/hold", { jobId: secondId });
    assert.equal(heldQueued.response.status, 202);
    assert.equal(heldQueued.body.held[0].id, secondId);
    assert.equal(heldQueued.body.queue.length, 0);
    assert.equal(runs.length, 1);
    const resumeQueued = await postJson(url, "/api/jobs/resume", { jobId: secondId });
    assert.equal(resumeQueued.body.queue[0].id, secondId);
    const holding = await postJson(url, "/api/jobs/hold", { jobId: firstId });
    assert.equal(holding.body.job.status, "holding");
    assert.equal(runs[0].terminated, 1);
    assert.equal(runs.length, 1);
    assert.equal((await jsonRequest(url, "/api/status")).body.job.status, "holding");
    runs[0].complete({ code: null, signal: "SIGTERM" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const held = await jsonRequest(url, "/api/status");
    assert.equal(held.body.job.id, secondId);
    assert.equal(held.body.held[0].id, firstId);
    assert.equal(held.body.held[0].stages.intake.status, "passed");
    assert.equal(held.body.held[0].stages.diagnosis.status, "blocked");
    assert.equal(runs[1].resume, false);
    writeFileSync(join(evidenceDirectory, "second.png"), Buffer.from("synthetic image"));
    for (let index = 0; index < 21; index += 1) {
      writeFileSync(join(evidenceDirectory, `second-${index}.png`), Buffer.from("synthetic image"));
    }
    const heldArtifacts = await jsonRequest(url, `/api/playwright/artifacts?jobId=${firstId}`);
    assert.deepEqual(heldArtifacts.body.artifacts.map((artifact) => artifact.name), ["first.png"]);
    const resumed = await postJson(url, "/api/jobs/resume", { jobId: firstId });
    assert.equal(resumed.body.queue[0].id, firstId);
    await postJson(url, "/api/job/input", { action: "comment", details: "Keep this pending comment from restarting an ended job." });
    const stopped = await postJson(url, "/api/job/stop", { jobId: secondId });
    assert.equal(stopped.body.job.status, "stopping");
    assert.equal(runs.length, 2);
    runs[1].complete({ code: 0 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    runs[0].onOutput("stdout", "FIXLAB_STAGE|intake|failed|Late stale executor marker.\n");
    const afterStop = await jsonRequest(url, "/api/status");
    assert.equal(afterStop.body.job.id, firstId);
    assert.equal(afterStop.body.history.find((job) => job.id === secondId).status, "cancelled");
    assert.equal(runs.length, 3);
    assert.equal(runs[2].sessionId, firstId);
    assert.equal(runs[2].resume, true);
    assert.match(runs[2].prompt, /do not replay completed updates/i);
    assert.equal(afterStop.body.job.stages.intake.status, "passed");
    const resumedArtifacts = await jsonRequest(url, `/api/playwright/artifacts?jobId=${firstId}`);
    assert.deepEqual(resumedArtifacts.body.artifacts.map((artifact) => artifact.name), ["first.png"]);
    await postJson(url, "/api/job/stop", { jobId: firstId });
    runs[2].complete({ code: 0 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const restarted = await postJson(url, "/api/jobs/restart", { jobId: secondId });
    assert.equal(restarted.response.status, 202, JSON.stringify(restarted.body));
    assert.notEqual(restarted.body.restartedJobId, secondId);
    assert.equal(restarted.body.job.baseBranch, "develop");
    assert.equal(runs[3].sessionId, restarted.body.restartedJobId);
    assert.equal(runs[3].resume, false);
    assert.match(runs[3].prompt, /Second lifecycle job/);
    assert.equal(restarted.body.history.find((job) => job.id === secondId).status, "cancelled");
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("lifecycle actions reject stale selections and retain ownership when termination fails", async () => {
  const repository = createRepository();
  const { runs, execute } = controlledExecutor();
  const { dashboard, url } = await startDashboard(repository, execute);
  try {
    const started = await postJson(url, "/api/jobs", { request: "Owned executor test", mode: "validate-only" });
    const jobId = started.body.job.id;
    await postJson(url, "/api/jobs", { request: "Waiting executor test", mode: "validate-only" });
    assert.equal((await postJson(url, "/api/job/stop", { jobId: "stale-selection" })).response.status, 409);
    assert.equal((await postJson(url, "/api/job/stop", {})).response.status, 400);
    assert.equal(runs[0].terminated, 0);
    runs[0].stopError = "Synthetic termination failure";
    const failed = await postJson(url, "/api/jobs/hold", { jobId });
    assert.equal(failed.response.status, 500);
    assert.match(failed.body.error, /Synthetic termination failure/);
    const status = await jsonRequest(url, "/api/status");
    assert.equal(status.body.job.status, "running");
    assert.equal(status.body.held.length, 0);
    assert.equal(status.body.queue.length, 1);
    assert.equal(runs.length, 1);
    delete runs[0].stopError;
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("ending a held failed job preserves its failure and original finish time", async () => {
  const repository = createRepository();
  const { runs, execute } = controlledExecutor();
  const { dashboard, url } = await startDashboard(repository, execute);
  try {
    const submitted = await postJson(url, "/api/jobs", { request: "Keep the original failure", mode: "validate-only" });
    const jobId = submitted.body.job.id;
    runs[0].complete({ code: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const failed = (await jsonRequest(url, "/api/status")).body.job;
    assert.equal(failed.status, "failed");
    const held = await postJson(url, "/api/jobs/hold", { jobId });
    assert.equal(held.body.held[0].status, "held");
    const ended = await postJson(url, "/api/job/stop", { jobId });
    const recorded = ended.body.history.find((job) => job.id === jobId);
    assert.equal(recorded.status, "failed");
    assert.equal(recorded.finishedAt, failed.finishedAt);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("shutdown waits for owned exit and retains late screenshots from normal browser output roots", async () => {
  const repository = createGitRepository();
  const { runs, execute } = controlledExecutor();
  const first = await startDashboard(repository, execute, null, { autoExitOnClose: false });
  let closed = false;
  try {
    const submitted = await postJson(first.url, "/api/jobs", { request: "Retain the final screenshot", mode: "validate-only" });
    const jobId = submitted.body.job.id;
    const testingPath = JSON.parse(runs[0].prompt.match(/^testing: (".*")$/mu)[1]);
    runs[0].onOutput("stdout", "Preparing the final capture.\n");
    const closing = first.dashboard.close().then(() => { closed = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(closed, false);
    assert.equal(runs[0].terminated, 1);
    assert.equal(existsSync(testingPath), true);
    const output = join(repository, "test-results");
    mkdirSync(output);
    writeFileSync(join(output, "late-close.png"), "synthetic image");
    runs[0].complete({ code: null, signal: "SIGTERM" });
    await closing;
    assert.equal(existsSync(testingPath), false);
    const second = await startDashboard(repository);
    try {
      const retained = await jsonRequest(second.url, `/api/playwright/artifacts?jobId=${jobId}`);
      assert.deepEqual(retained.body.artifacts.map((artifact) => artifact.name), ["late-close.png"]);
      rmSync(output, { recursive: true, force: true });
      const afterCleanup = await jsonRequest(second.url, `/api/playwright/artifacts?jobId=${jobId}`);
      assert.deepEqual(afterCleanup.body.artifacts.map((artifact) => artifact.name), ["late-close.png"]);
      assert.equal((await fetch(`${second.url}${afterCleanup.body.artifacts[0].url}`)).status, 200);
    } finally { await second.dashboard.close(); }
  } finally {
    if (!closed) {
      runs[0]?.complete({ code: null, signal: "SIGTERM" });
      await first.dashboard.close();
    }
    rmSync(repository, { recursive: true, force: true });
  }
});

test("End retains a failed job and its queue when Windows locks private inputs", { skip: process.platform !== "win32" }, async () => {
  const repository = createRepository();
  const { runs, execute } = controlledExecutor();
  const { dashboard, url } = await startDashboard(repository, execute);
  let locker;
  let lockCompletion;
  try {
    const started = await postJson(url, "/api/jobs", {
      request: "End despite a temporary file lock", mode: "validate-only",
      testing: { instructions: "Synthetic locking fixture." }
    });
    const jobId = started.body.job.id;
    const testingPath = JSON.parse(runs[0].prompt.match(/^testing: (".*")$/mu)[1]);
    runs[0].complete({ code: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await postJson(url, "/api/jobs", { request: "Do not run before End succeeds", mode: "validate-only" });
    locker = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
      $file = [System.IO.File]::Open($env:FIXLAB_TEST_LOCK_PATH, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None);
      [Console]::WriteLine("locked");
      [Console]::Out.Flush();
      [void][Console]::In.ReadLine();
      $file.Dispose();
    `], {
      env: { ...process.env, FIXLAB_TEST_LOCK_PATH: testingPath },
      windowsHide: true, stdio: ["pipe", "pipe", "pipe"]
    });
    lockCompletion = createProcessCompletion(locker, () => {});
    await once(locker.stdout, "data", { signal: AbortSignal.timeout(10000) });
    const failed = await postJson(url, "/api/job/stop", { jobId });
    assert.equal(failed.response.status, 500);
    const retained = await jsonRequest(url, "/api/status");
    assert.equal(retained.body.job.id, jobId);
    assert.equal(retained.body.job.status, "failed");
    assert.equal(retained.body.job.canResume, false);
    assert.match(retained.body.job.error, /cleanup failed/);
    assert.equal(retained.body.queue.length, 1);
    assert.equal(runs.length, 1);
    assert.equal((await postJson(url, "/api/jobs/restart", { jobId })).response.status, 409);
    locker.stdin.end("\n");
    await lockCompletion;
    const ended = await postJson(url, "/api/job/stop", { jobId });
    assert.equal(ended.response.status, 202);
    assert.equal(ended.body.history[0].id, jobId);
    assert.equal(runs.length, 2);
  } finally {
    if (locker && locker.exitCode === null && locker.signalCode === null) { locker.kill("SIGKILL"); }
    if (lockCompletion) { await lockCompletion; }
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("idle termination keeps the owned executor until actual exit", async () => {
  const repository = createRepository();
  const { runs, execute } = controlledExecutor();
  const { dashboard, url } = await startDashboard(repository, execute, null, { executionIdleTimeoutMs: 15 });
  try {
    const started = await postJson(url, "/api/jobs", { request: "Idle exit confirmation", mode: "validate-only" });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const waiting = await jsonRequest(url, "/api/status");
    assert.equal(runs[0].terminated, 1);
    assert.equal(waiting.body.job.status, "running");
    assert.equal(waiting.body.job.canResume, false);
    await postJson(url, "/api/jobs", { request: "Wait for owned exit", mode: "validate-only" });
    assert.equal(runs.length, 1);
    runs[0].complete({ code: null, signal: "SIGTERM" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const exited = await jsonRequest(url, "/api/status");
    assert.equal(exited.body.job.status, "failed");
    assert.equal(exited.body.queue.length, 1);
    const ended = await postJson(url, "/api/job/stop", { jobId: started.body.job.id });
    assert.equal(ended.body.history.find((job) => job.id === started.body.job.id).finishedAt, exited.body.job.finishedAt);
    assert.equal(runs.length, 2);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("held jobs and queued resumptions survive reopening without starting a second session", async () => {
  const repository = createGitRepository();
  let controls = controlledExecutor();
  let running = await startDashboard(repository, controls.execute);
  try {
    const first = await postJson(running.url, "/api/jobs", { request: "Original held session", mode: "validate-only" });
    const firstId = first.body.job.id;
    controls.runs[0].onOutput("stdout", "FIXLAB_STAGE|intake|passed|Original intake retained.\n");
    const second = await postJson(running.url, "/api/jobs", { request: "Unstarted held session", mode: "validate-only" });
    const secondId = second.body.queuedJob.id;
    await postJson(running.url, "/api/jobs/hold", { jobId: secondId });
    await postJson(running.url, "/api/jobs/hold", { jobId: firstId });
    controls.runs[0].complete({ code: null, signal: "SIGTERM" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await running.dashboard.close();
    controls = controlledExecutor();
    running = await startDashboard(repository, controls.execute);
    const restored = await jsonRequest(running.url, "/api/status");
    assert.equal(restored.body.job, null);
    assert.deepEqual(restored.body.held.map((job) => job.id).sort(), [firstId, secondId].sort());
    assert.equal(controls.runs.length, 0);
    await postJson(running.url, "/api/jobs/resume", { jobId: secondId });
    assert.equal(controls.runs[0].sessionId, secondId);
    assert.equal(controls.runs[0].resume, false);
    await postJson(running.url, "/api/jobs/resume", { jobId: firstId });
    await running.dashboard.close();
    controls = controlledExecutor();
    running = await startDashboard(repository, controls.execute);
    const queued = await jsonRequest(running.url, "/api/status");
    assert.equal(queued.body.job.id, secondId);
    assert.equal(queued.body.job.status, "failed");
    assert.equal(queued.body.queue[0].id, firstId);
    assert.equal(controls.runs.length, 0);
    await postJson(running.url, "/api/job/stop", { jobId: secondId });
    assert.equal(controls.runs[0].sessionId, firstId);
    assert.equal(controls.runs[0].resume, true);
    assert.match(controls.runs[0].prompt, /do not replay completed updates/i);
    assert.equal((await jsonRequest(running.url, "/api/status")).body.job.stages.intake.status, "passed");
  } finally {
    await running.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("reopening advances an authorized queue after the retained current job completed", async () => {
  const repository = createGitRepository();
  let controls = controlledExecutor();
  let running = await startDashboard(repository, controls.execute);
  try {
    await postJson(running.url, "/api/jobs", { request: "Completed retained job", mode: "validate-only" });
    const queued = await postJson(running.url, "/api/jobs", { request: "Authorized waiting job", mode: "validate-only" });
    const queuedId = queued.body.queuedJob.id;
    await running.dashboard.close();
    const historyPath = join(dirname(createCacheContext(repository).cachePath), "dashboard-jobs.json");
    const saved = JSON.parse(readFileSync(historyPath, "utf8"));
    const current = saved.jobs.find((job) => job.placement === "active");
    current.status = "passed";
    current.finishedAt = new Date().toISOString();
    current.stages = Object.fromEntries(FIXLAB_STAGES.map((stage) => [stage, { status: "passed", message: "Recorded before restart." }]));
    saved.jobs.push(...Array.from({ length: 25 }, (_, index) => ({
      ...current, id: `older-job-${index}`, placement: "history"
    })));
    writeFileSync(historyPath, JSON.stringify(saved));
    controls = controlledExecutor();
    running = await startDashboard(repository, controls.execute);
    assert.equal(controls.runs.length, 1);
    assert.equal(controls.runs[0].sessionId, queuedId);
    assert.equal((await jsonRequest(running.url, "/api/status")).body.job.id, queuedId);
    const retained = JSON.parse(readFileSync(historyPath, "utf8")).jobs;
    assert.equal(retained.filter((job) => job.placement === "history").length, 20);
    assert.equal(retained.length, 21);
  } finally {
    await running.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("held state survives reopening and ended failures do not return as active jobs", async () => {
  const repository = createGitRepository();
  const controls = controlledExecutor();
  let running = await startDashboard(repository, controls.execute);
  try {
    const started = await postJson(running.url, "/api/jobs", {
      request: "Retain the held job", mode: "validate-only"
    });
    const jobId = started.body.job.id;
    await postJson(running.url, "/api/job/input", {
      action: "comment", details: "private-lifecycle-input-sentinel"
    });
    await postJson(running.url, "/api/jobs/hold", { jobId });
    controls.runs[0].complete({ code: null, signal: "SIGTERM" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await running.dashboard.close();
    const restoredControls = controlledExecutor();
    running = await startDashboard(repository, restoredControls.execute);
    const restored = await jsonRequest(running.url, "/api/status");
    assert.equal(restored.body.job, null);
    assert.equal(restored.body.held[0].id, jobId);
    assert.equal(restored.body.held[0].status, "failed");
    assert.match(restored.body.held[0].error, /inputs expired/);
    assert.equal(restoredControls.runs.length, 0);
    assert.equal((await postJson(running.url, "/api/jobs/resume", { jobId })).response.status, 409);
    const ended = await postJson(running.url, "/api/job/stop", { jobId });
    assert.equal(ended.body.history[0].status, "failed");
    assert.equal((await postJson(running.url, "/api/jobs/restart", { jobId })).response.status, 409);
    await running.dashboard.close();
    running = await startDashboard(repository, restoredControls.execute);
    const reopened = await jsonRequest(running.url, "/api/status");
    assert.equal(reopened.body.job, null);
    assert.deepEqual(reopened.body.held, []);
    assert.equal(reopened.body.history[0].id, jobId);
    assert.equal(reopened.body.history[0].status, "failed");
    const saved = readFileSync(join(createCacheContext(repository).cachePath, "..", "dashboard-jobs.json"), "utf8");
    assert.doesNotMatch(saved, /private-lifecycle-input-sentinel/);
  } finally {
    await running.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("reopening during an unconfirmed hold or stop does not manufacture completion", () => {
  for (const status of ["holding", "stopping"]) {
    const recovered = recoverInterruptedDashboardJob({
      id: "interrupted-control", status, bugs: [],
      lastActivityAt: "2026-01-01T00:00:02.000Z",
      executionWindows: [{ start: "2026-01-01T00:00:01.000Z", end: null }],
      stages: Object.fromEntries(FIXLAB_STAGES.map((stage) => [stage, { status: "passed", message: "Earlier result." }]))
    });
    assert.equal(recovered.status, "failed");
    assert.match(recovered.error, /without an owned executor/);
    assert.equal(recovered.executionWindows[0].end, "2026-01-01T00:00:02.000Z");
  }
});

test("recovery blocks never-started held and queued jobs when original intake is incomplete", async () => {
  const repository = createGitRepository();
  const controls = controlledExecutor();
  let running = await startDashboard(repository, controls.execute);
  try {
    await postJson(running.url, "/api/jobs", { request: "Keep the executor occupied", mode: "validate-only" });
    const queued = await postJson(running.url, "/api/jobs", {
      request: "This queued request depends on its screenshot", mode: "validate-only",
      screenshots: [{
        name: "original.png", mimeType: "image/png",
        base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")
      }]
    });
    const held = await postJson(running.url, "/api/jobs", {
      request: `Retain every acceptance criterion ${"x".repeat(400)}`, mode: "validate-only"
    });
    await postJson(running.url, "/api/jobs/hold", { jobId: held.body.queuedJob.id });
    await running.dashboard.close();
    running = await startDashboard(repository, controls.execute);
    const status = (await jsonRequest(running.url, "/api/status")).body;
    assert.equal(status.queue.find((job) => job.id === queued.body.queuedJob.id).status, "queued");
    await postJson(running.url, "/api/jobs/hold", { jobId: queued.body.queuedJob.id });
    const queuedResume = await postJson(running.url, "/api/jobs/resume", { jobId: queued.body.queuedJob.id });
    assert.equal(queuedResume.response.status, 409);
    assert.match(queuedResume.body.error, /original intake/);
    const resumed = await postJson(running.url, "/api/jobs/resume", { jobId: held.body.queuedJob.id });
    assert.equal(resumed.response.status, 409);
    assert.match(resumed.body.error, /original intake/);
    assert.equal(controls.runs.length, 1);
  } finally {
    await running.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("reopening repeatedly never upgrades incomplete intake or missing screenshots into a restartable job", async () => {
  for (const withImage of [true, false]) {
    const repository = createGitRepository();
    let executions = 0;
    const execute = () => {
      executions += 1;
      return { completion: Promise.resolve({ code: 1 }), terminate() {} };
    };
    let running = await startDashboard(repository, execute);
    try {
      const started = await postJson(running.url, "/api/jobs", {
        request: withImage ? "Intake requires its screenshot" : `Preserve the complete request ${"x".repeat(400)}`,
        mode: "validate-only",
        screenshots: withImage ? [{
          name: "original.png", mimeType: "image/png",
          base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64")
        }] : []
      });
      assert.equal(started.response.status, 202);
      const jobId = started.body.job.id;
      await new Promise((resolve) => setTimeout(resolve, 20));
      for (let reopen = 0; reopen < 2; reopen += 1) {
        await running.dashboard.close();
        running = await startDashboard(repository, execute);
        await jsonRequest(running.url, "/api/status");
      }
      const restart = await postJson(running.url, "/api/jobs/restart", { jobId });
      assert.equal(restart.response.status, 409);
      assert.match(restart.body.error, /complete original intake or private inputs expired/);
      assert.equal(executions, 1);
    } finally {
      await running.dashboard.close();
      rmSync(repository, { recursive: true, force: true });
    }
  }
});

test("restart revalidates and copies available private stage inputs before retiring the old job", async () => {
  const repository = createRepository();
  const runs = [];
  const { dashboard, url } = await startDashboard(repository, (input) => {
    runs.push({ ...input, text: stagePrompt(input.prompt) });
    return { completion: Promise.resolve({ code: 1 }), terminate() {} };
  });
  try {
    const started = await postJson(url, "/api/jobs", {
      request: "Restart with attached test guidance", mode: "validate-only",
      testing: { files: [{ name: "acceptance.txt", content: "private-restart-input-sentinel" }] }
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const originalId = started.body.job.id;
    const originalTestingPath = JSON.parse(runs[0].prompt.match(/^testing: (".*")$/mu)[1]);
    const profilePath = join(repository, ".github", "fixlab", "repository-profile.json");
    const originalProfile = readFileSync(profilePath);
    writeFileSync(profilePath, "{}");
    assert.equal((await postJson(url, "/api/jobs/restart", { jobId: originalId })).response.status, 400);
    assert.equal(existsSync(originalTestingPath), true);
    writeFileSync(profilePath, originalProfile);
    const restarted = await postJson(url, "/api/jobs/restart", { jobId: originalId });
    assert.equal(restarted.response.status, 202, JSON.stringify(restarted.body));
    assert.notEqual(restarted.body.restartedJobId, originalId);
    assert.equal(runs.length, 2);
    assert.equal(runs[1].resume, false);
    const testingPath = JSON.parse(runs[1].prompt.match(/^testing: (".*")$/mu)[1]);
    const testing = readFileSync(testingPath, "utf8");
    const uploadedPath = JSON.parse(testing.match(/"path":\s*("[^"]+")/u)[1]);
    assert.equal(readFileSync(uploadedPath, "utf8"), "private-restart-input-sentinel");
    assert.doesNotMatch(JSON.stringify(restarted.body), /private-restart-input-sentinel/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard reports readiness and serves only known static assets", async () => {
  const repository = createRepository();
  const { dashboard, url } = await startDashboard(repository, () => {
    throw new Error("executor should not run");
  });

  try {
    const status = await jsonRequest(url, "/api/status");
    assert.equal(status.response.status, 200);
    assert.equal(status.body.readiness.repositoryReady, true);
    assert.equal(status.body.readiness.profileReady, true);
    assert.deepEqual(status.body.readiness.environments, [
      "local",
      "dev",
      "sit"
    ]);
    assert.equal(
      status.body.readiness.profileName,
      "Dashboard test repository"
    );

    const page = await fetch(`${url}/`);
    assert.equal(page.status, 200);
    const pageText = await page.text();
    assert.match(pageText, /FixLab Dashboard/);
    assert.match(pageText, /id="chat-thread"/);
    assert.match(pageText, /id="new-conversation"/);
    assert.match(pageText, /Message FixLab/);
    assert.match(pageText, /Bug or required enhancement/);
    assert.match(pageText, /Enter manually/);
    assert.match(pageText, /Load from Azure DevOps/);
    assert.match(pageText, /Load bugs/);
    assert.match(pageText, /Continue this job/);
    assert.match(pageText, /Screenshots \(optional\)/);
    assert.match(pageText, /Repository-defined validation context is loaded automatically/);
    assert.match(pageText, /proceeds autonomously/);

    const traversal = await fetch(`${url}/..%2fpackage.json`);
    assert.equal(traversal.status, 404);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("loads Azure DevOps intake and passes local screenshots without caching them", async () => {
  const repository = createGitRepository();
  const profilePath = join(
    repository,
    ".github",
    "fixlab",
    "repository-profile.json"
  );
  writeFileSync(
    profilePath,
    JSON.stringify(validProfile({
      name: "ADO intake repository",
      azureDevOps: {
        organization: "profile-org",
        project: "Profile Project"
      }
    }))
  );
  git(repository, [
    "add",
    join(".github", "fixlab", "repository-profile.json")
  ]);
  git(repository, ["commit", "--quiet", "-m", "Add ADO profile"]);

  const workItem = {
    id: 71,
    title: "Loaded bug",
    description: "Loaded description",
    reproduction: "Loaded reproduction",
    acceptanceCriteria: "Loaded acceptance",
    state: "Active",
    workItemType: "Bug",
    screenshots: [
      {
        name: "71-loaded.png",
        mimeType: "image/png",
        base64: Buffer.from([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
        ]).toString("base64")
      }
    ],
    imagesWarning: "",
    webUrl:
      "https://dev.azure.com/profile-org/Profile%20Project/_workitems/edit/71"
  };
  let loaderInput;
  let receivedPrompt;
  const executor = ({ prompt, onOutput }) => {
    receivedPrompt = prompt;
    onOutput(
      "stdout",
      "FIXLAB_BUG|71|external|upstream-system|The upstream system owns the rejected request; no repository change is required.\n"
    );
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|${stage} complete\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const workItemLoader = async (input) => {
    loaderInput = input;
    return workItem;
  };
  const { dashboard, url } = await startDashboard(
    repository,
    executor,
    workItemLoader
  );
  let screenshotPath;

  try {
    const loaded = await jsonRequest(url, "/api/azure-devops/load", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workItem: "71" })
    });
    assert.equal(loaded.response.status, 200);
    assert.equal(loaded.body.workItem.title, "Loaded bug");
    assert.equal(loaded.body.workItem.screenshots.length, 1);
    assert.equal(loaded.body.workItem.screenshots[0].name, "71-loaded.png");
    assert.equal(
      loaderInput.profile.azureDevOps.organization,
      "profile-org"
    );

    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
    ]);
    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Loaded bug and user notes.",
        requestType: "bug-fix",
        mode: "fix-and-validate",
        intakeSource: "azure-devops",
        workItem,
        screenshots: [
          {
            name: "screen.png",
            mimeType: "image/png",
            base64: png.toString("base64")
          }
        ]
      })
    });
    assert.equal(started.response.status, 202, JSON.stringify(started.body));
    assert.equal(started.body.job.intakeSource, "azure-devops");
    assert.equal(started.body.job.workItem.id, 71);
    assert.deepEqual(started.body.job.screenshots, [
      { name: "screen.png", mimeType: "image/png", bytes: 8 }
    ]);
    assert.equal("path" in started.body.job.screenshots[0], false);

    const pathLine = receivedPrompt
      .split(/\r?\n/)
      .find((line) => line.startsWith("- ") && line.endsWith(".png"));
    screenshotPath = pathLine?.slice(2);
    assert.ok(screenshotPath);
    assert.equal(existsSync(screenshotPath), true);
    assert.match(receivedPrompt, /Loaded Azure DevOps selection/);
    assert.match(
      receivedPrompt,
      /Do not search for or download additional Azure DevOps attachments/
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    const cacheContext = createCacheContext(repository);
    const cacheContent = readFileSync(cacheContext.cachePath, "utf8");
    assert.doesNotMatch(cacheContent, /screen\.png/);
    assert.doesNotMatch(cacheContent, /dashboard-artifacts/);
    assert.doesNotMatch(cacheContent, /Loaded description/);
  } finally {
    await dashboard.close();
    if (screenshotPath) {
      assert.equal(existsSync(screenshotPath), false);
    }
    rmSync(repository, { recursive: true, force: true });
  }
});

test("loads and starts one Azure DevOps multi-bug batch", async () => {
  const repository = createGitRepository();
  git(repository, [
    "remote",
    "add",
    "origin",
    "https://dev.azure.com/example/project/_git/dashboard-test"
  ]);
  let loadedProfile;
  const workItemLoader = async () => {
    throw new Error("single-item loader should not run");
  };
  workItemLoader.loadMany = async ({ workItems, profile }) => {
    loadedProfile = profile;
    return workItems.map((value) => ({
      id: Number(value),
      title: `Loaded bug ${value}`,
      description: "",
      reproduction: "",
      acceptanceCriteria: "",
      state: "Active",
      workItemType: "Bug",
      webUrl: `https://dev.azure.com/example/project/_workitems/edit/${value}`
    }));
  };
  let receivedPrompt = "";
  const executor = ({ onOutput, prompt }) => {
    receivedPrompt = prompt;
    for (const id of ["101", "202"]) {
      onOutput(
        "stdout",
        `FIXLAB_BUG|${id}|no-change|application|No repository change is required.\n`
      );
    }
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|${stage} complete\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(
    repository,
    executor,
    workItemLoader
  );

  try {
    const loaded = await jsonRequest(url, "/api/azure-devops/load", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workItems: ["101", "202"] })
    });
    assert.equal(loaded.response.status, 200, JSON.stringify(loaded.body));
    assert.equal(loaded.body.workItem, null);
    assert.deepEqual(
      loaded.body.workItems.map((item) => item.id),
      [101, 202]
    );
    assert.deepEqual(loadedProfile.azureDevOps, {
      organization: "example",
      project: "project"
    });
    const onboarding = await jsonRequest(url, "/api/onboarding");
    assert.deepEqual(onboarding.body.azureDevOps, {
      organization: "example",
      project: "project"
    });
    const savedOnboarding = await jsonRequest(
      url,
      "/api/onboarding/azure-devops",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organization: "saved-org",
          project: "saved-project"
        })
      }
    );
    assert.equal(savedOnboarding.response.status, 200);
    const savedProfile = JSON.parse(
      readFileSync(
        join(
          repository,
          ".github",
          "fixlab",
          "repository-profile.json"
        ),
        "utf8"
      )
    );
    assert.deepEqual(savedProfile.azureDevOps, {
      organization: "saved-org",
      project: "saved-project"
    });

    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request:
          "Azure DevOps Bug 101: First bug\n\nAzure DevOps Bug 202: Second bug",
        mode: "fix-and-validate",
        pullRequestStrategy: "per-bug",
        runAllUiScenarios: true,
        holdForManualLiveTest: true,
        intakeSource: "azure-devops",
        workItems: loaded.body.workItems
      })
    });
    assert.equal(started.response.status, 202, JSON.stringify(started.body));
    assert.equal(started.body.job.workItems.length, 2);
    assert.equal(started.body.job.pullRequestStrategy, "per-bug");
    assert.equal(started.body.job.runAllUiScenarios, true);
    assert.equal(started.body.job.holdForManualLiveTest, true);
    assert.equal(
      started.body.job.manualLiveTestUrl,
      "http://127.0.0.1:3000"
    );
    assert.equal("description" in started.body.job.workItems[0], false);
    receivedPrompt = stagePrompt(receivedPrompt);
    assert.match(receivedPrompt, /Pull request strategy: per-bug/);
    assert.match(receivedPrompt, /isolated delivery unit/);
    assert.match(receivedPrompt, /every repository-defined Playwright\/UI scenario/);
    assert.match(
      receivedPrompt,
      /Hold for manual local testing after Playwright: yes/
    );
    assert.match(
      receivedPrompt,
      /keep the FixLab-owned frontend running/
    );
    assert.match(receivedPrompt, /manual confirmation is pending/);
    assert.match(receivedPrompt, /users\/fixlab-test/);

    await new Promise((resolve) => setTimeout(resolve, 0));
    const completed = await jsonRequest(url, "/api/job");
    assert.equal(completed.body.job.status, "passed");
    assert.deepEqual(
      completed.body.job.bugs.map((bug) => bug.id),
      ["101", "202"]
    );
    assert.equal(
      completed.body.job.pullRequestReadiness.status,
      "created"
    );
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard parses complete stage markers and passes a job", async () => {
  const repository = createRepository();
  let receivedPrompt;
  const executor = ({ prompt, onOutput }) => {
    receivedPrompt = prompt;
    onOutput(
      "stdout",
      "FIXLAB_BUG|17037209|external|upstream-system|The upstream system rejected parent validation and the application surfaced the returned error.\n"
    );
    onOutput(
      "stdout",
      "FIXLAB_BUG|17032997|fixed|application|Generation status displays the generated object type.\n"
    );
    onOutput(
      "stdout",
      "FIXLAB_TEST|synthetic-intercepted|intercepted|Two rapid approvals produce one approval request and one submission.\n"
    );
    for (const stage of FIXLAB_STAGES) {
      onOutput(
        "stdout",
        `FIXLAB_STAGE|${stage}|passed|${stage} completed\n`
      );
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request:
          "Azure DevOps Bug 17037209: Remap failed\nURL: https://dev.azure.com/example/project/_workitems/edit/17037209\n\nAzure DevOps Bug 17032997: Generic generation status",
        mode: "fix-and-validate",
        targetEnvironment: "sit"
      })
    });
    assert.equal(started.response.status, 202);

    await new Promise((resolve) => setTimeout(resolve, 0));
    const result = await jsonRequest(url, "/api/job");
    assert.equal(result.body.job.status, "passed");
    assert.equal(result.body.job.error, null);
    assert.equal(result.body.job.requestType, "bug-fix");
    assert.equal(result.body.job.targetEnvironment, "sit");
    assert.deepEqual(result.body.job.testEvidence, {
      enabled: true,
      source: "synthetic-intercepted",
      mutationMode: "intercepted",
      requireScenarioEvidence: true,
      reported: true,
      scenario:
        "Two rapid approvals produce one approval request and one submission."
    });
    assert.deepEqual(result.body.job.bugs, [
      {
        id: "17037209",
        title: "Remap failed",
        url: "https://dev.azure.com/example/project/_workitems/edit/17037209",
        outcome: "external",
        owner: "upstream-system",
        summary:
          "The upstream system rejected parent validation and the application surfaced the returned error."
      },
      {
        id: "17032997",
        title: "Generic generation status",
        url: "",
        outcome: "fixed",
        owner: "application",
        summary: "Generation status displays the generated object type."
      }
    ]);
    receivedPrompt = stagePrompt(receivedPrompt);
    assert.match(receivedPrompt, /Read \.github\/fixlab\/repository-profile\.json/i);
    assert.match(receivedPrompt, /smallest complete change/i);
    assert.match(receivedPrompt, /Make no code change/i);
    assert.match(receivedPrompt, /self-review the effective diff/i);
    assert.match(receivedPrompt, /tests, type-checks, and builds/i);
    assert.match(
      receivedPrompt,
      /Do not skip Playwright merely because an unrelated non-browser/
    );
    assert.match(
      receivedPrompt,
      /Use local-stack only for profile-defined application startup and health/
    );
    assert.match(
      receivedPrompt,
      /Do not mark local-stack failed because a separate test, type-check, lint, or production build/
    );
    assert.match(receivedPrompt, /applications defined by the repository profile/i);
    assert.match(receivedPrompt, /repository-defined live test/i);
    assert.match(receivedPrompt, /Test synthesis: enabled/);
    assert.match(receivedPrompt, /Selected validation environment: sit/);
    assert.match(receivedPrompt, /Use exactly that repository-approved environment/);
    assert.match(receivedPrompt, /Do not silently fall back to local/);
    assert.match(
      receivedPrompt,
      /Configured test data source: synthetic-intercepted/
    );
    assert.match(receivedPrompt, /FIXLAB_TEST\|source\|mutation-mode\|scenario/);
    assert.match(receivedPrompt, /intercept every mutating request/);
    assert.match(
      receivedPrompt,
      /Save a non-sensitive screenshot for every browser journey/i
    );
    assert.match(
      receivedPrompt,
      /Treat a synthesized Playwright scenario as a transient validation artifact/
    );
    assert.match(
      receivedPrompt,
      /Do not add a newly generated authenticated test such as `\*\.auth\.spec\.ts`/
    );
    assert.match(
      receivedPrompt,
      /Remove its source file and any validation-only configuration edits before diff review/
    );
    assert.match(
      receivedPrompt,
      /Do not modify unrelated or stale browser journeys/
    );
    assert.match(receivedPrompt, /Do not invent or hardcode environment choices/i);
    assert.match(
      receivedPrompt,
      /create or update an authorized draft PR while independent validation continues/i
    );
    assert.match(
      receivedPrompt,
      /Start long-running independent validation commands in parallel/i
    );
    assert.match(
      receivedPrompt,
      /Keep the pull request draft and clearly marked validation-in-progress/i
    );
    assert.match(
      receivedPrompt,
      /Never mark it ready for review or report the pr stage passed until all required gates pass/i
    );
    assert.match(receivedPrompt, /authentication, unsafe-data approval/i);
    assert.match(receivedPrompt, /git status and effective diff/i);
    assert.match(receivedPrompt, /task-relevant symbols and files/i);
    assert.match(receivedPrompt, /Reuse this job\/session context/i);
    assert.match(receivedPrompt, /Do not reread unchanged files/i);
    assert.match(receivedPrompt, /reinstall available dependencies/i);
    assert.match(receivedPrompt, /commit changes and repository-profile or instruction changes as invalidation boundaries/i);
    assert.match(receivedPrompt, /do not feed unbounded raw output back into prompts/i);
    assert.match(receivedPrompt, /FIXLAB_STAGE\|stage\|status\|message/);
    assert.match(receivedPrompt, /FIXLAB_BUG\|id\|outcome\|owner\|summary/);
    assert.match(receivedPrompt, /Never generate markers through shell/);
    assert.match(receivedPrompt, /required machine-readable output/);
    assert.match(receivedPrompt, /before the terminal pr stage/);
    assert.match(
      receivedPrompt,
      /Do not call task_complete or return the final response/
    );
    assert.match(receivedPrompt, /external with owner upstream-system/);
    assert.match(receivedPrompt, /Do not create an empty pull request/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard fails a passed live test without required scenario evidence", async () => {
  const repository = createRepository();
  const executor = ({ onOutput }) => {
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|${stage} completed\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(
    repository,
    executor,
    null,
    { autoTestEvidence: false }
  );

  try {
    await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Require explicit browser scenario evidence.",
        mode: "validate-only"
      })
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const result = await jsonRequest(url, "/api/job");
    assert.equal(result.body.job.status, "failed");
    assert.equal(result.body.job.stages["live-test"].status, "failed");
    assert.match(result.body.job.error, /required FIXLAB_TEST/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard accepts rendered text stage markers", async () => {
  const repository = createRepository();
  const executor = ({ onOutput }) => {
    for (const stage of FIXLAB_STAGES) {
      const status =
        stage === "live-test"
          ? "skipped"
          : stage === "pr"
            ? "blocked"
            : "passed";
      onOutput(
        "stdout",
        `FIXLAB_STAGE ${stage} ${status} - ${stage} rendered result\n`
      );
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Validate rendered stage marker compatibility.",
        mode: "validate-only"
      })
    });
    assert.equal(started.response.status, 202);

    await new Promise((resolve) => setTimeout(resolve, 0));
    const result = await jsonRequest(url, "/api/job");
    assert.equal(result.body.job.status, "blocked");
    assert.equal(result.body.job.error, null);
    assert.equal(result.body.job.stages.intake.status, "passed");
    assert.equal(result.body.job.stages["live-test"].status, "skipped");
    assert.equal(result.body.job.stages.pr.status, "blocked");
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("branch sync blockers preserve the selected base and resume the same job", async () => {
  const repository = createRepository();
  const calls = [];
  const executor = ({ prompt, sessionId, resume, onOutput }) => {
    calls.push({ prompt, sessionId, resume });
    if (!resume) {
      onOutput("stdout", "FIXLAB_BRANCH|uncommitted\nFIXLAB_STAGE|fix|blocked|Uncommitted changes\n");
    } else {
      onOutput("stdout", "FIXLAB_BRANCH|uncommitted\nFIXLAB_STAGE|fix|blocked|Awaiting approval\n");
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);
  try {
    const invalid = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Fix issue", mode: "fix-and-validate", baseBranch: "--bad" })
    });
    assert.equal(invalid.response.status, 400);
    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Fix issue", mode: "fix-and-validate", baseBranch: "develop" })
    });
    assert.equal(started.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const blocked = await jsonRequest(url, "/api/job");
    assert.equal(blocked.body.job.baseBranch, "develop");
    assert.equal(blocked.body.job.branchSyncIssue, "uncommitted");
    assert.match(calls[0].prompt, /--base-branch develop/);
    const resumed = await jsonRequest(url, "/api/job/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "continue", details: "Show me the stash plan; do not execute it." })
    });
    assert.equal(resumed.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stillBlocked = await jsonRequest(url, "/api/job");
    assert.equal(stillBlocked.body.job.branchSyncIssue, "uncommitted");
    assert.equal(calls[1].sessionId, calls[0].sessionId);
    assert.match(calls[1].prompt, /--base-branch develop/);
    assert.match(calls[1].prompt, /wait for approval/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("blocked job accepts user input and resumes the same Agency session", async () => {
  const repository = createRepository();
  const calls = [];
  const executor = ({ prompt, sessionId, resume, onOutput }) => {
    calls.push({ prompt, sessionId, resume });
    if (!resume) {
      for (const stage of FIXLAB_STAGES) {
        const status =
          stage === "live-test"
            ? "blocked"
            : stage === "pr"
              ? "skipped"
              : "passed";
        onOutput(
          "stdout",
          `FIXLAB_STAGE|${stage}|${status}|${stage} result\n`
        );
      }
    } else {
      for (const stage of FIXLAB_STAGES) {
        onOutput(
          "stdout",
          `FIXLAB_STAGE|${stage}|passed|${stage} resumed\n`
        );
      }
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Validate an authenticated browser workflow.",
        mode: "validate-only"
      })
    });
    assert.equal(started.response.status, 202);
    assert.match(
      started.body.job.id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    const blocked = await jsonRequest(url, "/api/job");
    assert.equal(blocked.body.job.status, "blocked");
    assert.equal(blocked.body.job.canResume, true);
    assert.equal(blocked.body.job.stages["live-test"].status, "blocked");

    const resumed = await jsonRequest(url, "/api/job/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "continue",
        details: "Authentication is complete. Continue the browser validation."
      })
    });
    assert.equal(resumed.response.status, 202, JSON.stringify(resumed.body));
    assert.equal(resumed.body.job.inputCount, 1);

    await new Promise((resolve) => setTimeout(resolve, 0));
    const completed = await jsonRequest(url, "/api/job");
    assert.equal(completed.body.job.status, "passed");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].resume, false);
    assert.equal(calls[1].resume, true);
    assert.equal(calls[1].sessionId, calls[0].sessionId);
    assert.match(calls[1].prompt, /Authentication is complete/);
    assert.match(calls[1].prompt, /Resume the existing FixLab dashboard session/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("zero-progress failure retries as a fresh Copilot session", async () => {
  const repository = createRepository();
  const calls = [];
  const executor = ({ prompt, sessionId, resume, onOutput }) => {
    calls.push({ prompt, sessionId, resume });
    if (calls.length === 1) {
      return { completion: Promise.resolve({ code: 1 }), terminate() {} };
    }
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|${stage} retried\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Repair a launch-blocked defect.",
        mode: "fix-and-validate"
      })
    });
    assert.equal(started.response.status, 202);

    await new Promise((resolve) => setTimeout(resolve, 0));
    const failed = await jsonRequest(url, "/api/job");
    assert.equal(failed.body.job.status, "failed");
    assert.equal(failed.body.job.stages.intake.status, "pending");

    const retried = await jsonRequest(url, "/api/job/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "retry",
        details: "The plugin compatibility issue is fixed."
      })
    });
    assert.equal(retried.response.status, 202, JSON.stringify(retried.body));

    await new Promise((resolve) => setTimeout(resolve, 0));
    const completed = await jsonRequest(url, "/api/job");
    assert.equal(completed.body.job.status, "passed");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].resume, false);
    assert.equal(calls[1].resume, false);
    assert.equal(calls[1].sessionId, calls[0].sessionId);
    assert.match(calls[1].prompt, /Repair a launch-blocked defect/);
    assert.match(calls[1].prompt, /failed before FixLab completed any stage/);
    assert.match(calls[1].prompt, /plugin compatibility issue is fixed/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("running job queues a comment and resumes the same session", async () => {
  const repository = createRepository();
  const calls = [];
  let completeFirst;
  let firstOutput;
  const executor = ({ prompt, sessionId, resume, onOutput }) => {
    calls.push({ prompt, sessionId, resume });
    if (!resume) {
      firstOutput = onOutput;
      return {
        completion: new Promise((resolve) => {
          completeFirst = resolve;
        }),
        terminate() {}
      };
    }
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|comment applied\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Validate the current bug batch.",
        mode: "validate-only"
      })
    });
    const sessionId = started.body.job.id;

    const commented = await jsonRequest(url, "/api/job/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "comment",
        details:
          "Keep every validated outcome attached to the existing pull request."
      })
    });
    assert.equal(commented.response.status, 202);
    assert.equal(commented.body.queued, true);
    assert.equal(commented.body.job.inputCount, 1);
    assert.equal(commented.body.job.pendingInputCount, 1);

    for (const stage of FIXLAB_STAGES) {
      firstOutput("stdout", `FIXLAB_STAGE|${stage}|passed|initial result\n`);
    }
    completeFirst({ code: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const completed = await jsonRequest(url, "/api/job");
    assert.equal(completed.body.job.status, "passed");
    assert.equal(completed.body.job.pendingInputCount, 0);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].resume, true);
    assert.equal(calls[1].sessionId, sessionId);
    assert.match(calls[1].prompt, /existing pull request/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard checks and starts repository-owned Playwright authentication", async () => {
  const repository = createRepository();
  let receivedPrompt = "";
  const profilePath = join(
    repository,
    ".github",
    "fixlab",
    "repository-profile.json"
  );
  writeFileSync(
    profilePath,
    JSON.stringify(validProfile({
      name: "Playwright authentication repository",
      browserAutomation: {
        workingDirectory: ".",
        package: "@playwright/test",
        browser: "chromium",
        testCommand: "npm run test:e2e",
        testSynthesis: {
          enabled: true,
          defaultDataSource: "synthetic-intercepted",
          mutationMode: "intercepted",
          requireScenarioEvidence: true
        },
        authentication: {
          required: true,
          command: "node playwright-auth.js",
          statusPaths: ["e2e/.auth/user.json"]
        },
        dataSafety: {
          policy: "Use mocked data and intercept mutations.",
          productionAllowed: false
        }
      }
    }))
  );
  writeFileSync(
    join(repository, "playwright-auth.js"),
    'const fs = require("node:fs"); fs.mkdirSync("e2e/.auth", { recursive: true }); fs.writeFileSync("e2e/.auth/user.json", "{}");'
  );
  const screenshotDirectory = join(
    repository,
    "test-results"
  );
  const screenshot = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
  ]);
  const video = Buffer.from("webm-video-evidence");
  const { dashboard, url } = await startDashboard(
    repository,
    ({ prompt }) => {
      receivedPrompt = prompt;
      return { completion: new Promise(() => {}), terminate() {} };
    }
  );

  try {
    const initial = await jsonRequest(url, "/api/playwright/status");
    assert.equal(initial.response.status, 200);
    assert.equal(initial.body.configured, true);
    assert.equal(initial.body.ready, false);

    const started = await jsonRequest(url, "/api/playwright/connect", {
      method: "POST"
    });
    assert.equal(started.response.status, 202);
    assert.equal(started.body.started, true);

    let status;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      status = await jsonRequest(url, "/api/playwright/status");
      if (!status.body.running) {
        break;
      }
    }
    assert.equal(status.body.ready, true);
    assert.equal(status.body.lastResult.ok, true);
    assert.equal(status.body.paths[0].path, "e2e/.auth/user.json");

    const job = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Capture browser evidence.",
        requestType: "bug-fix",
        mode: "playwright-only",
        recordPlaywrightVideo: true
      })
    });
    assert.equal(job.response.status, 202);
    assert.equal(job.body.job.recordPlaywrightVideo, true);
    mkdirSync(screenshotDirectory, { recursive: true });
    writeFileSync(
      join(screenshotDirectory, "hold-option.png"),
      screenshot
    );
    writeFileSync(
      join(screenshotDirectory, "hold-option.webm"),
      video
    );
    const nestedDirectory = join(screenshotDirectory, "nested-journey");
    mkdirSync(nestedDirectory);
    writeFileSync(join(nestedDirectory, "nested-proof.png"), screenshot);
    const artifacts = await jsonRequest(
      url,
      `/api/playwright/artifacts?jobId=${job.body.job.id}`
    );
    assert.equal(artifacts.response.status, 200);
    assert.equal(artifacts.body.artifacts.length, 3);
    const imageArtifact = artifacts.body.artifacts.find(
      (artifact) => artifact.name === "hold-option.png"
    );
    const videoArtifact = artifacts.body.artifacts.find(
      (artifact) => artifact.name === "hold-option.webm"
    );
    assert.equal(imageArtifact.kind, "image");
    assert.equal(videoArtifact.kind, "video");
    assert.equal(videoArtifact.mimeType, "video/webm");
    assert.ok(
      artifacts.body.artifacts.some((artifact) =>
        /test-results[\\/]nested-journey[\\/]nested-proof\.png/u.test(
          artifact.relativePath
        )
      )
    );
    assert.match(
      imageArtifact.relativePath,
      /test-results[\\/]hold-option\.png/
    );
    const image = await fetch(
      `${url}${imageArtifact.url}`
    );
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), screenshot);
    const recording = await fetch(`${url}${videoArtifact.url}`);
    assert.equal(recording.status, 200);
    assert.equal(recording.headers.get("content-type"), "video/webm");
    assert.deepEqual(Buffer.from(await recording.arrayBuffer()), video);
    const partialRecording = await fetch(`${url}${videoArtifact.url}`, {
      headers: { Range: "bytes=0-3" }
    });
    assert.equal(partialRecording.status, 206);
    assert.equal(
      partialRecording.headers.get("content-range"),
      `bytes 0-3/${video.length}`
    );
    assert.deepEqual(
      Buffer.from(await partialRecording.arrayBuffer()),
      video.subarray(0, 4)
    );
    receivedPrompt = stagePrompt(receivedPrompt);
    assert.match(receivedPrompt, /Record Playwright video evidence: yes/);
    assert.match(receivedPrompt, /Save the recording as WebM or MP4/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("job-owned captures exclude intake and other jobs and remain viewable after End and reopening", async () => {
  const repository = createGitRepository();
  const outside = mkdtempSync(join(tmpdir(), "fixlab-evidence-outside-"));
  const { runs, execute } = controlledExecutor();
  let { dashboard, url } = await startDashboard(repository, execute);
  const screenshot = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  try {
    const started = await postJson(url, "/api/jobs", {
      request: "Keep browser proof with the selected job", mode: "playwright-only",
      screenshots: [{ name: "intake.png", mimeType: "image/png", base64: screenshot.toString("base64") }]
    });
    const id = started.body.job.id;
    const root = resolveArtifactRoot(repository);
    const inputs = join(root, id);
    const directory = join(inputs, "browser-journey");
    const output = join(root, "evidence", id);
    mkdirSync(directory);
    mkdirSync(output, { recursive: true });
    writeFileSync(join(directory, "full-page.png"), screenshot);
    writeFileSync(join(output, "new-capture.png"), screenshot);
    const inputPath = runs[0].prompt.match(/^- (.+[\\/]01-[a-f0-9]{16}\.png)$/mu)?.[1];
    assert.ok(inputPath);
    utimesSync(inputPath, new Date(), new Date());
    const other = join(root, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    mkdirSync(other);
    writeFileSync(join(other, "unrelated.png"), screenshot);
    writeFileSync(join(outside, "private.png"), screenshot);
    symlinkSync(outside, join(directory, "linked"), process.platform === "win32" ? "junction" : "dir");
    let evidence = await jsonRequest(url, `/api/playwright/artifacts?jobId=${id}`);
    assert.equal(evidence.response.status, 200);
    assert.deepEqual(evidence.body.artifacts.map((item) => item.name).sort(), ["full-page.png", "new-capture.png"]);
    assert.equal(runs.length, 1);
    await postJson(url, "/api/job/stop", { jobId: id });
    runs[0].complete({ code: null, signal: "SIGTERM" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(existsSync(inputs), false);
    evidence = await jsonRequest(url, `/api/playwright/artifacts?jobId=${id}`);
    assert.deepEqual(evidence.body.artifacts.map((item) => item.name).sort(), ["full-page.png", "new-capture.png"]);
    assert.equal(runs.length, 1);
    await dashboard.close();
    ({ dashboard, url } = await startDashboard(repository, execute));
    evidence = await jsonRequest(url, `/api/playwright/artifacts?jobId=${id}`);
    assert.equal(evidence.response.status, 200);
    assert.deepEqual(evidence.body.artifacts.map((item) => item.name).sort(), ["full-page.png", "new-capture.png"]);
    const image = await fetch(`${url}${evidence.body.artifacts[0].url}`);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), screenshot);
    symlinkSync(outside, inputs, process.platform === "win32" ? "junction" : "dir");
    const linked = await jsonRequest(url, `/api/playwright/artifacts?jobId=${id}`);
    assert.equal(linked.response.status, 400);
    assert.match(linked.body.error, /symbolic links/);
    rmSync(inputs, { recursive: true, force: true });
    assert.equal(existsSync(join(outside, "private.png")), true);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("evidence retention failures keep jobs and queues intact during automatic and direct transitions", async () => {
  for (const queued of [true, false]) {
    const repository = createRepository();
    const { runs, execute } = controlledExecutor();
    const { dashboard, url } = await startDashboard(repository, execute);
    const root = resolveArtifactRoot(repository);
    try {
      const started = await postJson(url, "/api/jobs", {
        request: "Keep the original job until its evidence is retained", mode: "validate-only"
      });
      const id = started.body.job.id;
      writeFileSync(join(root, id, "capture.png"), Buffer.from("synthetic capture"));
      mkdirSync(join(root, "evidence"));
      const blocked = join(root, "evidence", id);
      writeFileSync(blocked, "A file blocks the evidence directory.");
      if (queued) {
        await postJson(url, "/api/jobs", { request: "Waiting job", mode: "validate-only" });
      }
      for (const stage of FIXLAB_STAGES) {
        runs[0].onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|completed\n`);
      }
      runs[0].complete({ code: 0 });
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (!queued) {
        const next = await postJson(url, "/api/jobs", { request: "Replacement job", mode: "validate-only" });
        assert.equal(next.response.status, 500);
      }
      let state = await jsonRequest(url, "/api/status");
      assert.equal(state.body.job.id, id);
      assert.equal(state.body.job.status, "failed");
      assert.equal(state.body.queue.length, queued ? 1 : 0);
      assert.equal(runs.length, 1);
      const dismissal = await postJson(url, "/api/job/dismiss", {});
      assert.equal(dismissal.response.status, 500);
      assert.match(dismissal.body.error, /cleanup failed/);
      assert.equal((await jsonRequest(url, "/api/status")).body.job.id, id);
      rmSync(blocked);
      const ended = await postJson(url, "/api/job/stop", { jobId: id });
      assert.equal(ended.response.status, 202);
      state = await jsonRequest(url, "/api/status");
      assert.equal(state.body.history.find((job) => job.id === id).status, "failed");
      assert.equal(runs.length, queued ? 2 : 1);
      const evidence = await jsonRequest(url, `/api/playwright/artifacts?jobId=${id}`);
      assert.deepEqual(evidence.body.artifacts.map((item) => item.name), ["capture.png"]);
    } finally {
      await dashboard.close();
      removeArtifactDirectory(root);
      rmSync(repository, { recursive: true, force: true });
    }
  }
});

test("zero exit with missing terminal markers fails as incomplete", async () => {
  const repository = createRepository();
  const executor = ({ onOutput }) => {
    onOutput("stderr", "original validation error\n");
    onOutput("stdout", "FIXLAB_STAGE|intake|passed|request accepted\n");
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Validate the request.",
        requestType: "bug-fix",
        mode: "validate-only"
      })
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const result = await jsonRequest(url, "/api/job");

    assert.equal(result.body.job.status, "failed");
    assert.match(result.body.job.error, /Incomplete stage markers/);
    assert.equal(
      result.body.job.logs.some(
        (entry) => entry.message === "original validation error"
      ),
      true
    );
    assert.equal(result.body.job.stages.diagnosis.status, "pending");
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard queues concurrent jobs and starts the next passed job", async () => {
  const repository = createRepository();
  let resolveJob;
  let firstOutput;
  let executorCalls = 0;
  const completion = new Promise((resolve) => {
    resolveJob = resolve;
  });
  const executor = ({ onOutput }) => {
    executorCalls += 1;
    if (executorCalls === 1) {
      firstOutput = onOutput;
      return { completion, terminate() {} };
    }
    return { completion: new Promise(() => {}), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    const invalid = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "",
        requestType: "unknown",
        mode: "unknown"
      })
    });
    assert.equal(invalid.response.status, 400);

    const invalidRequestType = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Reject this request type.",
        requestType: "feature",
        mode: "validate-only"
      })
    });
    assert.equal(invalidRequestType.response.status, 400);
    assert.match(invalidRequestType.body.error, /requestType/);

    const first = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Keep this job active.",
        requestType: "bug-fix",
        mode: "playwright-only"
      })
    });
    assert.equal(first.response.status, 202);
    assert.equal(first.body.job.mode, "playwright-only");

    const second = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Run this job second.",
        requestType: "bug-fix",
        mode: "validate-only"
      })
    });
    assert.equal(second.response.status, 202);
    assert.equal(second.body.queued, true);
    assert.equal(second.body.queue.length, 1);
    assert.equal(second.body.queue[0].position, 1);
    assert.equal(second.body.queue[0].status, "queued");
    assert.equal(second.body.queue[0].mode, "validate-only");
    assert.deepEqual(
      Object.keys(second.body.queue[0].stages),
      FIXLAB_STAGES
    );

    for (const stage of FIXLAB_STAGES) {
      firstOutput(
        "stdout",
        `FIXLAB_STAGE|${stage}|passed|completed\n`
      );
    }
    resolveJob({ code: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const status = await jsonRequest(url, "/api/status");
    assert.equal(executorCalls, 2);
    assert.equal(status.body.job.request, "Run this job second.");
    assert.equal(status.body.job.status, "running");
    assert.deepEqual(status.body.queue, []);
    assert.equal(status.body.history.length, 1);
    assert.equal(status.body.history[0].request, "Keep this job active.");
    assert.equal(status.body.history[0].status, "passed");
    assert.deepEqual(
      Object.values(status.body.history[0].stages).map(
        (stage) => stage.status
      ),
      FIXLAB_STAGES.map(() => "passed")
    );
    assert.deepEqual(status.body.history[0].logs, []);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard dismisses a failed job and starts the next queued job", async () => {
  const repository = createRepository();
  let executorCalls = 0;
  const executor = () => {
    executorCalls += 1;
    if (executorCalls === 1) {
      return {
        completion: Promise.resolve({ code: 1 }),
        terminate() {}
      };
    }
    return { completion: new Promise(() => {}), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    const first = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "This failed job should remain in history.",
        requestType: "bug-fix",
        mode: "validate-only"
      })
    });
    assert.equal(first.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const failed = await jsonRequest(url, "/api/job");
    assert.equal(failed.body.job.status, "failed");

    const second = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Start this queued job after dismissal.",
        requestType: "bug-fix",
        mode: "validate-only"
      })
    });
    assert.equal(second.response.status, 202);
    assert.equal(second.body.queued, true);

    const dismissed = await jsonRequest(url, "/api/job/dismiss", {
      method: "POST"
    });
    assert.equal(dismissed.response.status, 202, JSON.stringify(dismissed.body));
    assert.equal(dismissed.body.dismissedJob.status, "failed");
    assert.equal(dismissed.body.job.request, "Start this queued job after dismissal.");
    assert.equal(dismissed.body.job.status, "running");
    assert.deepEqual(dismissed.body.queue, []);
    assert.equal(dismissed.body.history[0].status, "failed");
    assert.equal(executorCalls, 2);

    const rejected = await jsonRequest(url, "/api/job/dismiss", {
      method: "POST"
    });
    assert.equal(rejected.response.status, 409);
    assert.match(rejected.body.error, /still running/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("runtime token reports without cache-write counts preserve measured totals and unknown writes", async () => {
  const repository = createRepository();
  const { dashboard, url } = await startDashboard(repository, ({ onOutput }) => {
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|completed\n`);
    }
    onOutput("stdout", "Tokens     ↑ 2.0m (1.6m cached) • ↓ 41.2k (8.0k reasoning)\n");
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  });
  try {
    await postJson(url, "/api/jobs", { request: "Measure the current runtime report format", mode: "validate-only" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const status = await jsonRequest(url, "/api/status");
    assert.deepEqual(status.body.job.usage, {
      reported: true, inputTokens: 2_000_000, cachedInputTokens: 1_600_000,
      cacheWriteTokens: null, outputTokens: 41_200, cacheReusePercent: 80
    });
    const metrics = await jsonRequest(url, "/api/metrics?period=all");
    assert.equal(metrics.body.metrics.totalInputTokens, 2_000_000);
    assert.equal(metrics.body.metrics.totalOutputTokens, 41_200);
    assert.equal(metrics.body.metrics.totalCacheWriteTokens, null);
    assert.equal(metrics.body.metrics.usageJobs, 1);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard persists privacy-safe token and duration metrics", async () => {
  const repository = createGitRepository();
  const executor = ({ onOutput }) => {
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|completed\n`);
    }
    onOutput(
      "stdout",
      "Tokens ↑ 2.4m (1.9m cached, 367.4k written) • ↓ 14.8k\n"
    );
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const first = await startDashboard(repository, executor);

  try {
    const started = await jsonRequest(first.url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Private request text must not persist.",
        requestType: "bug-fix",
        mode: "validate-only"
      })
    });

    assert.equal(started.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const metrics = await jsonRequest(
      first.url,
      "/api/metrics?period=24h"
    );
    assert.equal(metrics.body.metrics.queued, 1);
    assert.equal(metrics.body.metrics.completed, 1);
    assert.equal(metrics.body.metrics.totalInputTokens, 2_400_000);
    assert.equal(metrics.body.metrics.totalCachedInputTokens, 1_900_000);
    assert.equal(metrics.body.metrics.totalCacheWriteTokens, 367_400);
    assert.equal(metrics.body.metrics.totalOutputTokens, 14_800);
    assert.equal(metrics.body.metrics.cacheReusePercent, 79.2);

    const context = createCacheContext(repository);
    const metricsPath = join(
      dirname(context.cachePath),
      "dashboard-metrics.json"
    );
    const persisted = readFileSync(metricsPath, "utf8");
    assert.doesNotMatch(persisted, /Private request text/);
    assert.doesNotMatch(persisted, /comments|screenshots|logs/);
  } finally {
    await first.dashboard.close();
  }

  const second = await startDashboard(repository, () => {
    throw new Error("executor should not run while reading metrics");
  });
  try {
    const metrics = await jsonRequest(
      second.url,
      "/api/metrics?period=all"
    );
    assert.equal(metrics.body.metrics.queued, 1);
    assert.equal(metrics.body.metrics.completed, 1);
    assert.equal(metrics.body.metrics.cacheReusePercent, 79.2);
  } finally {
    await second.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard restores private job summaries and PR readiness after restart", async () => {
  const repository = createGitRepository();
  const executor = ({ onOutput }) => {
    onOutput(
      "stdout",
      "FIXLAB_BUG|17032997|fixed|application|The focused source correction is complete.\n"
    );
    for (const stage of FIXLAB_STAGES.slice(0, -1)) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|completed\n`);
    }
    onOutput(
      "stdout",
      "FIXLAB_STAGE|pr|blocked|Approval is required before creating the pull request.\n"
    );
    onOutput("stdout", "Draft: https://github.com/example/project/pull/12\n");
    onOutput("stdout", "Unsafe: https://github.com/example/project/pull/13?token=private\n");
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const first = await startDashboard(repository, executor);
  let jobId;

  try {
    const started = await jsonRequest(first.url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Azure DevOps Bug 17032997: Persist this bug\nURL: https://dev.azure.com/example/project/_workitems/edit/17032997",
        requestType: "bug-fix",
        mode: "fix-and-validate"
      })
    });
    assert.equal(started.response.status, 202);
    jobId = started.body.job.id;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const status = await jsonRequest(first.url, "/api/status");
    assert.equal(status.body.job.status, "blocked");
    assert.equal(
      status.body.job.pullRequestReadiness.status,
      "approval-required"
    );
  } finally {
    await first.dashboard.close();
  }

  const second = await startDashboard(repository, () => {
    throw new Error("executor should not run while restoring dashboard history");
  });
  try {
    const status = await jsonRequest(second.url, "/api/status");
    assert.equal(status.body.job.id, jobId);
    assert.equal(status.body.job.canResume, true);
    assert.equal(status.body.job.bugs[0].id, "17032997");
    assert.equal(status.body.job.bugs[0].url, "https://dev.azure.com/example/project/_workitems/edit/17032997");
    assert.deepEqual(status.body.job.pullRequestLinks, ["https://github.com/example/project/pull/12"]);
    assert.equal(
      status.body.job.pullRequestReadiness.status,
      "approval-required"
    );

    const context = createCacheContext(repository);
    const historyPath = join(
      dirname(context.cachePath),
      "dashboard-jobs.json"
    );
    const persisted = readFileSync(historyPath, "utf8");
    assert.match(persisted, /Persist this bug/);
    assert.doesNotMatch(
      persisted,
      /logs|screenshots|authentication|source content|token=private/
    );
  } finally {
    await second.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard recovers an orphaned running job as failed and resumable", async () => {
  const repository = createGitRepository();
  const historyPath = join(dirname(createCacheContext(repository).cachePath), "dashboard-jobs.json");
  const executor = () => ({
    completion: new Promise(() => {}),
    terminate() {}
  });
  const first = await startDashboard(repository, executor);
  let jobId;
  let interruptedSnapshot;

  try {
    const started = await jsonRequest(first.url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Persist this running job before restart.",
        requestType: "bug-fix",
        mode: "fix-and-validate"
      })
    });
    jobId = started.body.job.id;
    await jsonRequest(first.url, "/api/status");
    interruptedSnapshot = readFileSync(historyPath);
  } finally {
    await first.dashboard.close();
  }
  writeFileSync(historyPath, interruptedSnapshot);

  const second = await startDashboard(repository, () => {
    throw new Error("executor should not run while recovering a job");
  });
  try {
    const status = await jsonRequest(second.url, "/api/status");
    assert.equal(status.body.job.id, jobId);
    assert.equal(status.body.job.status, "failed");
    assert.equal(status.body.job.canResume, true);
    assert.equal(status.body.job.stages.intake.status, "failed");
    assert.match(status.body.job.error, /without an owned executor process/);
  } finally {
    await second.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard recovery preserves a completed manual live-test hold", async () => {
  const repository = createGitRepository();
  const historyPath = join(dirname(createCacheContext(repository).cachePath), "dashboard-jobs.json");
  const executor = ({ onOutput }) => {
    for (const stage of FIXLAB_STAGES) {
      const status =
        stage === "live-test"
          ? "blocked"
          : stage === "fix" || stage === "pr"
            ? "skipped"
            : "passed";
      onOutput(
        "stdout",
        `FIXLAB_STAGE|${stage}|${status}|${stage} completed\n`
      );
    }
    return { completion: new Promise(() => {}), terminate() {} };
  };
  const first = await startDashboard(repository, executor);
  let jobId;
  let interruptedSnapshot;

  try {
    const started = await jsonRequest(first.url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Retain this manual live-test hold after restart.",
        requestType: "bug-fix",
        mode: "validate-only",
        holdForManualLiveTest: true
      })
    });
    jobId = started.body.job.id;
    await jsonRequest(first.url, "/api/status");
    interruptedSnapshot = readFileSync(historyPath);
  } finally {
    await first.dashboard.close();
  }
  writeFileSync(historyPath, interruptedSnapshot);

  const second = await startDashboard(repository, () => {
    throw new Error("executor should not run while recovering a job");
  });
  try {
    const status = await jsonRequest(second.url, "/api/status");
    assert.equal(status.body.job.id, jobId);
    assert.equal(status.body.job.status, "blocked");
    assert.equal(status.body.job.canResume, true);
    assert.equal(status.body.job.stages["live-test"].status, "blocked");
    assert.equal(status.body.job.error, null);
  } finally {
    await second.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard stops an executor that exceeds the output idle timeout", async () => {
  const repository = createRepository();
  let resolveCompletion;
  let terminated = 0;
  const executor = () => ({
    completion: new Promise((resolve) => {
      resolveCompletion = resolve;
    }),
    terminate() {
      terminated += 1;
      resolveCompletion({ code: null, signal: "SIGTERM" });
    }
  });
  const { dashboard, url } = await startDashboard(
    repository,
    executor,
    null,
    { executionIdleTimeoutMs: 25 }
  );

  try {
    await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Stop this job when the executor becomes idle.",
        requestType: "bug-fix",
        mode: "fix-and-validate"
      })
    });

    let status;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      status = await jsonRequest(url, "/api/status");
      if (status.body.job.status === "failed") {
        break;
      }
    }
    assert.equal(terminated, 1);
    assert.equal(status.body.job.status, "failed");
    assert.equal(status.body.job.canResume, true);
    assert.match(status.body.job.error, /produced no output/);
    assert.ok(status.body.job.lastActivityAt);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard shutdown terminates only its active executor handle", async () => {
  const repository = createRepository();
  let terminated = 0;
  const executor = () => ({
    completion: new Promise(() => {}),
    terminate() {
      terminated += 1;
    }
  });
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Keep this job active until shutdown.",
        requestType: "bug-fix",
        mode: "validate-only"
      })
    });
    await dashboard.close();
    assert.equal(terminated, 1);
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard bounds retained raw logs while preserving stage summaries", async () => {
  const repository = createRepository();
  const executor = ({ onOutput }) => {
    for (let index = 0; index < MAX_JOB_LOG_ENTRIES + 20; index += 1) {
      onOutput("stdout", `diagnostic line ${index}\n`);
    }
    onOutput(
      "stdout",
      "FIXLAB_TEST|synthetic-intercepted|intercepted|Bounded logging scenario evidence.\n"
    );
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|${stage} summary\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Exercise bounded logging.",
        requestType: "bug-fix",
        mode: "fix-and-validate"
      })
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const result = await jsonRequest(url, "/api/job");

    assert.equal(result.body.job.status, "passed");
    assert.equal(result.body.job.logs.length, MAX_JOB_LOG_ENTRIES);
    assert.equal(result.body.job.droppedLogs, 29);
    assert.equal(result.body.job.stages.pr.message, "pr summary");
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard exposes bounded safe agent activity separately from raw logs", async () => {
  const repository = createRepository();
  const executor = ({ onOutput }) => {
    for (let index = 0; index < MAX_JOB_ACTIVITY_ENTRIES + 5; index += 1) {
      onOutput(
        "stdout",
        `FIXLAB_ACTIVITY|diagnosis|Evidence update ${index}\n`
      );
    }
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|${stage} summary\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  try {
    await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Show structured agent analysis.",
        requestType: "bug-fix",
        mode: "fix-and-validate"
      })
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const result = await jsonRequest(url, "/api/job");

    assert.equal(
      result.body.job.status,
      "passed",
      JSON.stringify(result.body.job)
    );
    assert.equal(result.body.job.activity.length, MAX_JOB_ACTIVITY_ENTRIES);
    assert.deepEqual(result.body.job.activity[0], {
      timestamp: result.body.job.activity[0].timestamp,
      stage: "diagnosis",
      message: "Evidence update 5"
    });
    assert.equal(
      result.body.job.logs.some((entry) =>
        entry.message.startsWith("FIXLAB_ACTIVITY|")
      ),
      true
    );
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("dashboard cache hits and invalidates on profile or HEAD changes", async () => {
  const repository = createGitRepository();
  const prompts = [];
  const executor = ({ prompt, onOutput }) => {
    prompts.push(prompt);
    onOutput("stdout", "raw diagnostic output that must not be cached\n");
    for (const stage of FIXLAB_STAGES) {
      const summary =
        stage === "review" ? "token=must-not-be-cached" : `${stage} concise`;
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|${summary}\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  };
  const { dashboard, url } = await startDashboard(repository, executor);

  async function runJob(label) {
    const started = await jsonRequest(url, "/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: label,
        requestType: "bug-fix",
        mode: "fix-and-validate"
      })
    });
    assert.equal(started.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  try {
    await runJob("first request is not cache content");
    assert.doesNotMatch(prompts[0], /Verified same-repository cache summary/);

    await runJob("second request is not cache content");
    assert.match(prompts[1], /Verified same-repository cache summary/);
    assert.match(prompts[1], /"result": "passed"/);

    const profilePath = join(
      repository,
      ".github",
      "fixlab",
      "repository-profile.json"
    );
    writeFileSync(
      profilePath,
      JSON.stringify(validProfile({ name: "Changed profile" }))
    );
    await runJob("profile hash invalidation");
    assert.doesNotMatch(prompts[2], /Verified same-repository cache summary/);

    await runJob("changed profile cache hit");
    assert.match(prompts[3], /Verified same-repository cache summary/);

    writeFileSync(join(repository, "tracked.txt"), "changed HEAD\n");
    git(repository, ["add", "tracked.txt"]);
    git(repository, ["commit", "--quiet", "-m", "Change HEAD"]);
    await runJob("HEAD invalidation");
    assert.doesNotMatch(prompts[4], /Verified same-repository cache summary/);

    const cacheContext = createCacheContext(repository);
    const cacheContent = readFileSync(cacheContext.cachePath, "utf8");
    const cache = JSON.parse(cacheContent);
    assert.ok(Buffer.byteLength(cacheContent) <= MAX_CACHE_BYTES);
    assert.ok(cache.entries.length <= MAX_CACHE_ENTRIES);
    assert.doesNotMatch(cacheContent, /raw diagnostic output/);
    assert.doesNotMatch(cacheContent, /first request is not cache content/);
    assert.doesNotMatch(cacheContent, /must-not-be-cached/);
    assert.match(cacheContent, /omitted potentially sensitive summary/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("validate-only prompt prohibits repository changes", () => {
  const prompt = buildJobPrompt({
    request: "Check the current behavior.",
    mode: "validate-only",
    requestType: "bug-fix"
  });

  assert.match(prompt, /Do not edit files/);
  assert.match(prompt, /create commits/);
  assert.match(prompt, /create pull requests/);
  assert.match(prompt, /without creating or updating a pull request/);
  assert.match(prompt, /fix and pr stages must be explicitly skipped/);
  assert.match(prompt, /FIXLAB_ACTIVITY\|stage\|summary/);
  assert.match(prompt, /not hidden chain-of-thought/);
});

test("selected non-production data falls back to synthetic only when required", () => {
  const prompt = buildJobPrompt({
    request: "Validate result rendering against DEV data.",
    mode: "validate-only",
    requestType: "bug-fix",
    targetEnvironment: "dev",
    testEvidence: {
      enabled: true,
      source: "non-production-read-only",
      mutationMode: "intercepted",
      requireScenarioEvidence: true
    }
  });

  assert.match(prompt, /Use the selected dev backend and API as the primary/);
  assert.match(prompt, /Do not fulfill or intercept business-data reads while the selected backend is available/);
  assert.match(prompt, /returns no safe records capable of exercising/);
  assert.match(prompt, /fall back to synthetic-intercepted data/);
  assert.match(prompt, /Do not replace an expected empty-state assertion with synthetic data/);
  assert.match(prompt, /FIXLAB_TEST with source synthetic-intercepted and mutation mode intercepted/);
  assert.match(prompt, /A synthetic pass proves the UI behavior only/);
  assert.match(prompt, /do not claim the selected backend or its data was validated/);
});

test("backend-first prompt guidance requires environment and read-only source", () => {
  const withoutEnvironment = buildJobPrompt({
    request: "Validate result rendering.",
    mode: "validate-only",
    requestType: "bug-fix",
    testEvidence: {
      enabled: true,
      source: "non-production-read-only",
      mutationMode: "intercepted",
      requireScenarioEvidence: true
    }
  });
  assert.doesNotMatch(
    withoutEnvironment,
    /backend and API as the primary business-data source/
  );

  const withoutReadOnlySource = buildJobPrompt({
    request: "Validate result rendering against DEV data.",
    mode: "validate-only",
    requestType: "bug-fix",
    targetEnvironment: "dev",
    testEvidence: {
      enabled: true,
      source: "profile-defined",
      mutationMode: "profile-defined",
      requireScenarioEvidence: true
    }
  });
  assert.doesNotMatch(
    withoutReadOnlySource,
    /backend and API as the primary business-data source/
  );
});

test("dashboard rejects validation environments outside the profile allowlist", async () => {
  const repository = createRepository();
  const { dashboard, url } = await startDashboard(repository, () => {
    throw new Error("executor should not run");
  });

  try {
    for (const targetEnvironment of ["uat", "production"]) {
      const result = await jsonRequest(url, "/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          request: "Validate the selected environment.",
          mode: "playwright-only",
          targetEnvironment
        })
      });
      assert.equal(result.response.status, 400);
      assert.match(result.body.error, /targetEnvironment/);
    }
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("playwright-only prompt skips review and runs only required browser steps", () => {
  const prompt = buildJobPrompt({
    request: "Validate the Hold option in the browser.",
    mode: "playwright-only",
    requestType: "bug-fix"
  });

  assert.match(prompt, /Run a FixLab playwright-only job/);
  assert.match(prompt, /minimum setup required by the repository profile/);
  assert.match(prompt, /verify browser authentication/);
  assert.match(prompt, /focused Playwright journey/);
  assert.match(prompt, /Skip source diagnosis, separate reproduction, implementation, diff review/);
  assert.match(prompt, /Do not edit files/);
  assert.match(prompt, /Do not reinstall dependencies that are already available/);
  assert.match(
    prompt,
    /diagnosis, reproduce, fix, review, and pr stages must be explicitly skipped/
  );
});

test("small-enhancement prompt uses the risk-scaled fast path", () => {
  const prompt = buildJobPrompt({
    request: "Add a compact optional label.",
    mode: "fix-and-validate",
    requestType: "small-enhancement"
  });

  assert.match(prompt, /Request type: small-enhancement/);
  assert.match(prompt, /concise acceptance contract/);
  assert.match(prompt, /affected surface/);
  assert.match(prompt, /Do not manufacture a failing defect reproduction/);
  assert.match(prompt, /smallest existing focused test/);
  assert.match(prompt, /Skip broad test suites and full builds/);
  assert.match(prompt, /review, live-test, and pull-request evidence/);
  assert.match(prompt, /make no unrelated changes/);
});

test("ADO test imports are optional read-only specifications stored only as private testing-stage inputs", async () => {
  const repository = createGitRepository();
  const source = "https://example.visualstudio.com/Project/_testPlans/define?planId=10&suiteId=20";
  let prompt;
  let imports = 0;
  const loader = async () => assert.fail("test cases must not be loaded through bug intake");
  loader.loadTestCases = async (input) => {
    imports += 1;
    assert.equal(input.source, source);
    assert.equal(input.includeChildSuites, false);
    return {
      source,
      cases: [{ id: 42, title: "Test boundary", webUrl: "https://dev.azure.com/example/Project/_workitems/edit/42",
        content: "ADO specification sentinel: Action: Submit synthetic product. Expected: Validation message." }],
      warnings: []
    };
  };
  const { dashboard, url } = await startDashboard(repository, (input) => {
    prompt = input.prompt;
    return { completion: new Promise(() => {}), terminate() {} };
  }, loader);
  try {
    const loaded = await jsonRequest(url, "/api/azure-devops/test-cases", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, includeChildSuites: false })
    });
    assert.equal(loaded.response.status, 200);
    assert.equal(imports, 1);
    assert.equal(prompt, undefined, "reading cases must not start an agent");
    const status = await jsonRequest(url, "/api/status");
    assert.equal(status.body.job, null);
    const result = await jsonRequest(url, "/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Validate the selected boundary.", mode: "validate-only",
        testing: { files: [{ name: "ado-test-cases.md", content: loaded.body.cases[0].content }] }
      })
    });
    assert.equal(result.response.status, 202);
    assert.doesNotMatch(prompt, /ADO specification sentinel|Submit synthetic product/);
    assert.equal(result.body.job.testingSummary.fileCount, 1);
    const testingPath = JSON.parse(prompt.match(/^testing: (".*")$/mu)[1]);
    const testing = readFileSync(testingPath, "utf8");
    const files = JSON.parse(testing.split("Supplied test files (read only those relevant to the acceptance criteria):\n")[1]);
    assert.match(readFileSync(files[0].path, "utf8"), /ADO specification sentinel/);
    const historyPath = join(dirname(createCacheContext(repository).cachePath), "dashboard-jobs.json");
    assert.doesNotMatch(readFileSync(historyPath, "utf8"), /ADO specification sentinel|Submit synthetic product|ado-test-cases/);
    loader.loadTestCases = async () => { throw new Error("ADO returned HTTP 403. Verify test access."); };
    const denied = await jsonRequest(url, "/api/azure-devops/test-cases", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source })
    });
    assert.equal(denied.response.status, 400);
    assert.match(denied.body.error, /HTTP 403/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("live-site specifications select an approved target and keep authentication and retries target-bound", async () => {
  const repository = createGitRepository();
  const profile = validProfile();
  profile.browserAutomation.targets = {
    "hosted-dev": { environment: "dev", url: "https://app.dev.example.test", statusPaths: [".auth/hosted-dev/state.json"] },
    "hosted-sit": { environment: "sit", url: "https://app.sit.example.test", statusPaths: [".auth/hosted-sit/state.json"] }
  };
  profile.browserAutomation.authentication = {
    required: true,
    command: `node -e "const fs=require('node:fs');const p='.auth/'+process.env.FIXLAB_BROWSER_TARGET;fs.mkdirSync(p,{recursive:true});fs.writeFileSync(p+'/state.json',process.env.FIXLAB_TARGET_ENVIRONMENT);"`,
    statusPaths: [".auth/local/state.json"]
  };
  writeFileSync(join(repository, ".github", "fixlab", "repository-profile.json"), JSON.stringify(profile));
  const executions = [];
  const { dashboard, url } = await startDashboard(repository, (input) => {
    executions.push(input);
    for (const stage of FIXLAB_STAGES) {
      input.onOutput("stdout", `FIXLAB_STAGE|${stage}|${stage === "live-test" ? "blocked" : "skipped"}|Synthetic prerequisite result.\n`);
    }
    return { completion: new Promise((resolve) => setTimeout(() => resolve({ code: 0 }), 10)), terminate() {} };
  });
  const submit = (body) => jsonRequest(url, "/api/jobs", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request: "Validate the supplied scenario.", mode: "playwright-only", ...body })
  });
  try {
    const readiness = inspectRepository(repository);
    assert.equal(readiness.profileReady, true, readiness.error);
    assert.deepEqual(readiness.browserTargets.map((target) => target.id), ["hosted-dev", "hosted-sit"]);
    for (const body of [
      { browserTarget: "https://unapproved.example.test", targetEnvironment: "dev" },
      { browserTarget: "hosted-sit", targetEnvironment: "dev" },
      { browserTarget: "hosted-dev", targetEnvironment: "dev", mode: "fix-and-validate" },
      { browserTarget: "hosted-dev", targetEnvironment: "dev", holdForManualLiveTest: true },
      { testing: { instructions: "Open https://app.dev.example.test and https://app.sit.example.test" } },
      { testing: { instructions: "Open https://user:password@app.dev.example.test" } },
      { browserTarget: "hosted-dev", testing: { instructions: "Open https://user:password@app.dev.example.test" } },
      { browserTarget: "local", testing: { files: [{ name: "cases.md", content: "Open https://user:password@app.dev.example.test" }] } }
    ]) {
      const rejected = await submit(body);
      assert.equal(rejected.response.status, 400, JSON.stringify(body));
    }
    assert.equal(executions.length, 0);
    const accepted = await submit({
      testing: { files: [{ name: "cases.md", content: "Private case sentinel. Open https://app.dev.example.test/search. Expect the deployed search page." }] }
    });
    assert.equal(accepted.response.status, 202);
    assert.equal(accepted.body.job.browserTarget, "hosted-dev");
    assert.equal(accepted.body.job.targetEnvironment, "dev");
    assert.equal(accepted.body.job.testEvidence.mutationMode, "none");
    assert.equal(executions[0].environment.FIXLAB_BROWSER_TARGET, "hosted-dev");
    assert.equal(executions[0].environment.FIXLAB_TARGET_ENVIRONMENT, "dev");
    assert.match(executions[0].prompt, /Current application target: https:\/\/app.dev.example.test/);
    assert.doesNotMatch(executions[0].prompt, /Private case sentinel|Expect the deployed search page/);
    assert.match(stagePrompt(executions[0].prompt), /Do not start local applications, use localhost/);
    assert.match(stagePrompt(executions[0].prompt), /full bounded sign-in window/);
    assert.match(stagePrompt(executions[0].prompt), /separate subprocess.*FIXLAB_BROWSER_WRITE_MODE=none/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const firstJob = (await jsonRequest(url, "/api/job")).body.job;
    mkdirSync(join(repository, "test-results"));
    const oldImage = join(repository, "test-results", "dev.png");
    writeFileSync(oldImage, "synthetic image");
    const captureTime = new Date(Date.parse(firstJob.finishedAt) - 1);
    utimesSync(oldImage, captureTime, captureTime);
    const oldArtifacts = await jsonRequest(url, `/api/playwright/artifacts?jobId=${firstJob.id}`);
    assert.deepEqual(oldArtifacts.body.artifacts.map((artifact) => artifact.name), ["dev.png"]);
    const before = await jsonRequest(url, "/api/playwright/status");
    assert.equal(before.body.ready, false);
    assert.equal(before.body.paths[0].path, ".auth/hosted-dev/state.json");
    const connected = await jsonRequest(url, "/api/playwright/connect", { method: "POST" });
    assert.equal(connected.response.status, 202);
    let status;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      status = await jsonRequest(url, "/api/playwright/status");
      if (!status.body.running) { break; }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(status.body.ready, true);
    assert.equal(readFileSync(join(repository, ".auth", "hosted-dev", "state.json"), "utf8"), "dev");
    const local = await jsonRequest(url, "/api/playwright/status?browserTarget=local&targetEnvironment=dev");
    assert.equal(local.body.ready, false, "hosted authentication must not make localhost ready");
    const resumed = await jsonRequest(url, "/api/job/input", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "retry", details: "Use the selected approved site.", browserTarget: "hosted-sit", targetEnvironment: "sit" })
    });
    assert.equal(resumed.response.status, 202);
    assert.equal(resumed.body.job.id, accepted.body.job.id);
    assert.equal(resumed.body.job.browserTarget, "hosted-sit");
    assert.equal(executions[1].resume, true);
    assert.equal(executions[1].environment.FIXLAB_BROWSER_TARGET, "hosted-sit");
    assert.match(executions[1].prompt, /Earlier local browser evidence is not proof/);
    assert.ok(resumed.body.job.browserAttempt > (firstJob.browserAttempt ?? 0));
    const refreshedPolicy = stagePrompt(executions[1].prompt);
    assert.match(refreshedPolicy, /Application target: https:\/\/app.sit.example.test/);
    assert.doesNotMatch(refreshedPolicy, /Application target: https:\/\/app.dev.example.test/);
    const refreshedTesting = readFileSync(JSON.parse(executions[1].prompt.match(/^testing: (".*")$/mu)[1]), "utf8");
    const refreshedFiles = JSON.parse(refreshedTesting.split("Supplied test files (read only those relevant to the acceptance criteria):\n")[1]);
    assert.match(readFileSync(refreshedFiles[0].path, "utf8"), /Private case sentinel/);
    assert.equal((await fetch(`${url}${oldArtifacts.body.artifacts[0].url}`)).status, 404);
    assert.equal((await jsonRequest(url, `/api/playwright/artifacts?jobId=${firstJob.id}`)).body.artifacts.length, 0);
    const nextTarget = await jsonRequest(url, "/api/playwright/status");
    assert.equal(nextTarget.body.ready, false, "one live site's authentication cannot satisfy another");
    assert.equal(nextTarget.body.paths[0].path, ".auth/hosted-sit/state.json");
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("restarting a live-site job regenerates target-correct stage policies without localhost fallback", async () => {
  const repository = createGitRepository();
  const profile = validProfile();
  profile.browserAutomation.targets = {
    "hosted-dev": { environment: "dev", url: "https://app.dev.example.test", statusPaths: [".auth/hosted-dev/state.json"] }
  };
  writeFileSync(join(repository, ".github", "fixlab", "repository-profile.json"), JSON.stringify(profile));
  let current = await startDashboard(repository, ({ onOutput }) => {
    onOutput("stdout", "FIXLAB_STAGE|intake|passed|Scoped the deployed scenario.\n");
    return { completion: new Promise(() => {}), terminate() {} };
  });
  let resumed;
  try {
    const submitted = await jsonRequest(current.url, "/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Validate the deployed page.", mode: "playwright-only", browserTarget: "hosted-dev" })
    });
    assert.equal(submitted.response.status, 202);
    await current.dashboard.close();
    current = await startDashboard(repository, (input) => {
      resumed = input;
      return { completion: new Promise(() => {}), terminate() {} };
    });
    const retried = await jsonRequest(current.url, "/api/job/input", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "retry", details: "Resume the same deployed-site validation." })
    });
    assert.equal(retried.response.status, 202);
    assert.equal(retried.body.job.browserTarget, "hosted-dev");
    assert.equal(resumed.environment.FIXLAB_BROWSER_TARGET, "hosted-dev");
    assert.match(stagePrompt(resumed.prompt), /Application target: https:\/\/app.dev.example.test/);
    assert.doesNotMatch(stagePrompt(resumed.prompt), /FIXLAB_BROWSER_TARGET=undefined|Application target: undefined/);
  } finally {
    await current.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("removing a saved hosted target does not prevent dashboard startup or silently select local", async () => {
  const repository = createGitRepository();
  const profilePath = join(repository, ".github", "fixlab", "repository-profile.json");
  const profile = validProfile();
  profile.browserAutomation.targets = {
    hosted: { environment: "dev", url: "https://app.dev.example.test", statusPaths: [".auth/hosted/state.json"] }
  };
  writeFileSync(profilePath, JSON.stringify(profile));
  let running = await startDashboard(repository, () => ({ completion: Promise.resolve({ code: 1 }), terminate() {} }));
  try {
    const submitted = await postJson(running.url, "/api/jobs", {
      request: "Keep the hosted target identity", mode: "playwright-only", browserTarget: "hosted"
    });
    assert.equal(submitted.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await running.dashboard.close();
    delete profile.browserAutomation.targets;
    writeFileSync(profilePath, JSON.stringify(profile));
    running = await startDashboard(repository, () => assert.fail("An obsolete target cannot execute"));
    const job = (await jsonRequest(running.url, "/api/status")).body.job;
    assert.equal(job.browserTarget, "hosted");
    assert.equal(job.canResume, false);
    assert.match(job.error, /target is no longer available/);
    assert.equal((await postJson(running.url, "/api/job/input", { action: "retry", details: "Retry" })).response.status, 409);
  } finally {
    await running.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("live-site configuration rejects unsafe origins and overlapping or escaping authentication state", () => {
  const repository = createRepository();
  const profile = validProfile();
  profile.browserAutomation.authentication.statusPaths = [".auth/local/state.json"];
  try {
    for (const environment of ["integration", "qa", "staging"]) {
      const allowed = structuredClone(profile);
      allowed.environments.push(environment);
      allowed.browserAutomation.targets = {
        hosted: { environment, url: "https://app.example.test", statusPaths: [".auth/hosted/state.json"] }
      };
      assert.equal(configuredBrowserTargets(allowed, repository).hosted.environment, environment);
    }
    for (const target of [
      { environment: "prod", url: "https://app.example.test", statusPaths: [".auth/live/state.json"] },
      { environment: "dev", url: "http://app.example.test", statusPaths: [".auth/live/state.json"] },
      { environment: "dev", url: "https://user:password@app.example.test", statusPaths: [".auth/live/state.json"] },
      { environment: "dev", url: "https://app.example.test/path", statusPaths: [".auth/live/state.json"] },
      { environment: "dev", url: "https://app.example.test", statusPaths: ["../state.json"] },
      { environment: "dev", url: "https://app.example.test", statusPaths: [".auth/local/state.json"] }
    ]) {
      profile.browserAutomation.targets = { hosted: target };
      assert.throws(() => configuredBrowserTargets(profile, repository));
    }
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

test("saved live-test settings preserve target contracts and reject unsafe update scopes", () => {
  const repository = createRepository();
  const profile = validProfile();
  const rows = ["dev", "sit", "uat"].map((environment) => ({
    environment, url: `https://app.${environment}.example.test`,
    allowUpdates: true, baseUrls: [`https://api.example.test/${environment}/v1`],
    methods: ["POST", "PUT", "PATCH"]
  }));
  try {
    const saved = updateBrowserSettings(profile, rows, repository);
    assert.equal(profile.browserAutomation.targets, undefined, "save must not mutate the loaded profile");
    assert.ok(saved.environments.includes("uat"));
    for (const [id, target] of Object.entries(configuredBrowserTargets(saved, repository))) {
      assert.equal(target.writeScope.enabled, true);
      assert.deepEqual(Object.keys(saved.browserAutomation.targets[id]), ["environment", "url", "statusPaths"]);
    }
    const invalidScopes = [
      { dev: { enabled: true, baseUrls: [], methods: ["POST"] } },
      { dev: { enabled: true, baseUrls: ["http://api.example.test/dev/"], methods: ["POST"] } },
      { dev: { enabled: true, baseUrls: ["https://api.example.test/dev/%2e%2e/sit/"], methods: ["POST"] } },
      { dev: { enabled: true, baseUrls: ["https://api.example.test/dev/"], methods: ["DELETE"] } },
      { prod: { enabled: true, baseUrls: ["https://api.example.test/"], methods: ["POST"] } },
      {
        dev: { enabled: true, baseUrls: ["https://api.example.test/v1"], methods: ["POST"] },
        sit: { enabled: true, baseUrls: ["https://api.example.test/v1/nested"], methods: ["POST"] }
      }
    ];
    for (const scopes of invalidScopes) {
      const invalid = structuredClone(saved);
      invalid.browserAutomation.dataSafety.browserWrites = scopes;
      assert.throws(() => configuredBrowserWriteScopes(invalid));
    }
    const unsafe = structuredClone(saved);
    delete unsafe.browserAutomation.targets;
    delete unsafe.browserAutomation.dataSafety.productionAllowed;
    assert.throws(() => configuredBrowserWriteScopes(unsafe));
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
});

test("live-test access persists with revision checks and is reapplied on explicit environment retries", async () => {
  const repository = createGitRepository();
  const executions = [];
  let running = false;
  const { dashboard, url } = await startDashboard(repository, (input) => {
    executions.push(input);
    input.onOutput("stdout", "FIXLAB_STAGE|live-test|blocked|Synthetic prerequisite.\n");
    return { completion: running ? new Promise(() => {}) : Promise.resolve({ code: 0 }), terminate() {} };
  });
  const post = (path, body) => jsonRequest(url, path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  try {
    const initial = await jsonRequest(url, "/api/browser-settings");
    assert.equal(initial.response.status, 200);
    assert.equal(initial.body.authentication, undefined);
    const environments = ["dev", "sit", "uat"].map((environment) => ({
      environment, url: `https://app.${environment}.example.test`, allowUpdates: true,
      baseUrls: [`https://api.example.test/${environment}/v1/`]
    }));
    const saved = await post("/api/browser-settings", { revision: initial.body.revision, environments });
    assert.equal(saved.response.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.saved, true);
    assert.equal((await post("/api/browser-settings", { revision: initial.body.revision, environments })).response.status, 409);
    const disk = JSON.parse(readFileSync(join(repository, ".github", "fixlab", "repository-profile.json"), "utf8"));
    assert.equal(disk.browserAutomation.dataSafety.browserWrites.sit.enabled, true);
    const submitted = await post("/api/jobs", {
      request: "Validate a deployed update.", mode: "playwright-only", browserTarget: "hosted-sit"
    });
    assert.equal(submitted.response.status, 202);
    assert.equal(submitted.body.job.testEvidence.mutationMode, "approved-write");
    assert.equal(executions[0].environment.FIXLAB_BROWSER_WRITE_MODE, "approved-write");
    assert.match(stagePrompt(executions[0].prompt), /dataSafety.browserWrites.sit/);
    assert.match(stagePrompt(executions[0].prompt), /separate subprocess.*FIXLAB_BROWSER_WRITE_MODE=none/);
    assert.match(executions[0].prompt, /Do not edit files, create commits/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const priorAttempt = (await jsonRequest(url, "/api/job")).body.job.browserAttempt;
    const changed = await post("/api/browser-settings", {
      revision: saved.body.revision,
      environments: environments.map((row) => ({ ...row, baseUrls: row.baseUrls.map((base) => base.replace("/v1/", "/v2/")) }))
    });
    assert.equal(changed.response.status, 200);
    const sameTarget = await post("/api/job/input", { action: "retry", details: "Retry the same target with current access." });
    assert.equal(sameTarget.response.status, 202);
    assert.equal(sameTarget.body.job.browserTarget, "hosted-sit");
    assert.ok(sameTarget.body.job.browserAttempt > priorAttempt);
    assert.notEqual(executions[1].prompt.match(/^testing: (".*")$/mu)[1], executions[0].prompt.match(/^testing: (".*")$/mu)[1]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const disabled = await post("/api/browser-settings", {
      revision: changed.body.revision,
      environments: environments.map((row) => ({ ...row, allowUpdates: false }))
    });
    assert.equal(disabled.response.status, 200);
    running = true;
    const retried = await post("/api/job/input", { action: "retry", details: "use dev" });
    assert.equal(retried.response.status, 202, JSON.stringify(retried.body));
    assert.equal(retried.body.job.id, submitted.body.job.id);
    assert.equal(retried.body.job.browserTarget, "hosted-dev");
    assert.equal(retried.body.job.targetEnvironment, "dev");
    assert.equal(retried.body.job.testEvidence.mutationMode, "none");
    assert.equal(executions[2].environment.FIXLAB_BROWSER_WRITE_MODE, "none");
    assert.match(executions[2].prompt, /repository profile changed/);
    assert.equal((await post("/api/browser-settings", {
      revision: disabled.body.revision, environments
    })).response.status, 409);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("live-test settings reject a linked profile without changing its destination", async (t) => {
  const repository = createRepository();
  const profilePath = join(repository, ".github", "fixlab", "repository-profile.json");
  const sharedPath = join(repository, "shared-profile.json");
  renameSync(profilePath, sharedPath);
  try {
    symlinkSync(sharedPath, profilePath, "file");
  } catch (error) {
    rmSync(repository, { recursive: true, force: true });
    if (error.code !== "EPERM") { throw error; }
    t.skip("Creating file symlinks requires a Windows privilege unavailable on this machine.");
    return;
  }
  const before = readFileSync(sharedPath, "utf8");
  const { dashboard, url } = await startDashboard(repository);
  try {
    const initial = await jsonRequest(url, "/api/browser-settings");
    const saved = await postJson(url, "/api/browser-settings", {
      revision: initial.body.revision,
      environments: [{ environment: "dev", url: "https://app.dev.example.test", allowUpdates: false }]
    });
    assert.equal(saved.response.status, 400);
    assert.match(saved.body.error, /linked profile/);
    assert.equal(readFileSync(sharedPath, "utf8"), before);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("live setup discovers candidates without executing and guards API-only execution", async () => {
  const repository = createRepository();
  const frontend = join(repository, "web");
  const api = join(repository, "api");
  const outside = mkdtempSync(join(tmpdir(), "fixlab-discovery-outside-"));
  mkdirSync(frontend);
  mkdirSync(api);
  writeFileSync(join(frontend, "package.json"), JSON.stringify({
    dependencies: { react: "1", "@playwright/test": "1" },
    scripts: { start: "never-execute-private-sentinel", "test:e2e": "playwright test" }
  }));
  writeFileSync(join(api, "Api.csproj"), '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>');
  writeFileSync(join(outside, "package.json"), JSON.stringify({
    dependencies: { react: "1" }, scripts: { start: "private-outside-sentinel" }
  }));
  symlinkSync(outside, join(repository, "linked-discovery"), process.platform === "win32" ? "junction" : "dir");
  let launches = 0;
  const { dashboard, url } = await startDashboard(repository, () => {
    launches += 1;
    throw new Error("Discovery must not launch anything");
  });
  try {
    const discovered = await jsonRequest(url, "/api/live-test-discovery");
    assert.equal(discovered.response.status, 200);
    assert.ok(discovered.body.applications.some((app) => app.kind === "browser" && app.directory === "web"));
    assert.ok(discovered.body.applications.some((app) => app.kind === "api" && app.directory === "api"));
    assert.ok(discovered.body.runners.some((runner) => runner.directory === "web"));
    assert.doesNotMatch(JSON.stringify(discovered.body), /private-sentinel|outside-sentinel|linked-discovery/);
    assert.equal(launches, 0);
    const initial = await jsonRequest(url, "/api/live-test-configuration");
    const configuration = {
      mode: "api", appDirectory: "api", appCommand: "dotnet run --project Api.csproj",
      port: 5000, healthUrl: "http://127.0.0.1:5000/health", testDirectory: "web",
      testCommand: "npm run test:e2e", authRequired: false,
      authPaths: [], apiOrigins: ["https://dev.example.test"]
    };
    const invalid = await postJson(url, "/api/live-test-configuration", {
      revision: initial.body.revision, configuration: { ...configuration, appDirectory: "linked-discovery" }
    });
    assert.equal(invalid.response.status, 400);
    const saved = await postJson(url, "/api/live-test-configuration", {
      revision: initial.body.revision, configuration
    });
    assert.equal(saved.response.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.apiExecution, false);
    const persisted = JSON.parse(readFileSync(join(repository, ".github", "fixlab", "repository-profile.json"), "utf8"));
    assert.equal(persisted.browserAutomation.mode, "api");
    assert.equal(persisted.applications.backend.workingDirectory, "api");
    assert.equal(persisted.applications.frontend.command, "npm start");
    assert.deepEqual(persisted.browserAutomation.dataSafety.allowedMethods, ["GET", "HEAD", "OPTIONS"]);
    assert.equal((await postJson(url, "/api/live-test-configuration", {
      revision: initial.body.revision, configuration
    })).response.status, 409);
    const job = await postJson(url, "/api/jobs", { request: "Run live validation.", mode: "validate-only" });
    assert.equal(job.response.status, 400);
    assert.match(job.body.error, /API-only live execution is not supported/);
    assert.equal((await postJson(url, "/api/playwright/connect", {})).response.status, 400);
    assert.equal(launches, 0);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("stage inputs stay out of intake, history and cache while reported usage remains visible", async () => {
  const repository = createGitRepository();
  let prompt;
  const { dashboard, url } = await startDashboard(repository, (input) => {
    prompt = input.prompt;
    return { completion: new Promise(() => {}), terminate() {} };
  });
  let testingPath;
  try {
    writeFileSync(join(repository, "test_existing.py"), "def test_existing():\n    assert True\n");
    const result = await jsonRequest(url, "/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Validate the acceptance criteria.", mode: "validate-only",
        testing: {
          review: "Review-only sentinel: boundary correctness.",
          instructions: "Testing-only sentinel: include the empty state.",
          files: [
            { path: "test_existing.py" },
            { name: "cases.feature", content: "Scenario: empty state\nThen no rows are shown\n" }
          ]
        }
      })
    });
    assert.equal(result.response.status, 202);
    assert.doesNotMatch(prompt, /Review-only sentinel|Testing-only sentinel|Scenario: empty state|def test_existing/);
    assert.ok(Buffer.byteLength(prompt) < Buffer.byteLength(buildJobPrompt({
      request: "Validate the acceptance criteria.", mode: "validate-only"
    })) * 0.6, "initial staged prompt should be materially smaller than the legacy whole-lifecycle prompt");
    assert.equal(result.body.job.usage.reported, false);
    assert.equal(result.body.job.promptBytes, Buffer.byteLength(prompt));
    assert.equal(result.body.job.testingSummary.fileCount, 2);
    const reviewPath = JSON.parse(prompt.match(/^review: (".*")$/mu)[1]);
    testingPath = JSON.parse(prompt.match(/^testing: (".*")$/mu)[1]);
    assert.match(readFileSync(reviewPath, "utf8"), /Review-only sentinel/);
    const testing = readFileSync(testingPath, "utf8");
    assert.match(testing, /Testing-only sentinel/);
    assert.match(testing, /Reuse a supplied or existing equivalent test/);
    assert.match(testing, /"source":"repository"/);
    assert.match(testing, /"source":"uploaded"/);
    const uploaded = JSON.parse(testing.split("Supplied test files (read only those relevant to the acceptance criteria):\n")[1])[1];
    assert.equal(readFileSync(uploaded.path, "utf8"), "Scenario: empty state\nThen no rows are shown\n");
    assert.doesNotMatch(testing, /Review-only sentinel/);
    const historyPath = join(dirname(createCacheContext(repository).cachePath), "dashboard-jobs.json");
    assert.doesNotMatch(readFileSync(historyPath, "utf8"), /sentinel|cases\.feature|test_existing|testing-input|review-input/);
  } finally {
    await dashboard.close();
    assert.equal(existsSync(testingPath), false);
    rmSync(repository, { recursive: true, force: true });
  }
});

test("testing inputs reject oversized, unsafe and escaping files without launching", async () => {
  const repository = createRepository();
  const outside = mkdtempSync(join(tmpdir(), "fixlab-outside-tests-"));
  const profile = validProfile();
  try {
    writeFileSync(join(outside, "test_external.py"), "assert True\n");
    mkdirSync(join(repository, ".auth"));
    writeFileSync(join(repository, ".auth", "user.json"), "{}");
    symlinkSync(outside, join(repository, "linked"), process.platform === "win32" ? "junction" : "dir");
    mkdirSync(join(repository, "sessions", "dev"), { recursive: true });
    mkdirSync(join(repository, "sessions", "profile"));
    writeFileSync(join(repository, "sessions", "dev", "session.json"), "{}");
    writeFileSync(join(repository, "sessions", "profile", "session.json"), "{}");
    profile.browserAutomation.authentication.statusPaths = ["sessions/dev/session.json", "sessions/profile"];
    symlinkSync(join(repository, "sessions"), join(repository, "session-alias"), process.platform === "win32" ? "junction" : "dir");
    writeFileSync(join(repository, "bearer.txt"), "Bearer abcdefghijklmnopqrstuvwxyz");
    writeFileSync(join(repository, "invalid.txt"), Buffer.from([0xc3, 0x28]));
    writeFileSync(join(repository, "binary.txt"), "case\u0000data");
    writeFileSync(join(repository, "url.txt"), "https://user:password@app.example.test");
    writeFileSync(join(repository, "user.json"), JSON.stringify({
      cookies: [{ name: "session", value: "private-cookie" }], origins: []
    }));
    for (const files of [
      [{ path: "..\\test_escape.py" }],
      [{ path: "linked/test_external.py" }],
      [{ path: ".auth/user.json" }],
      [{ path: "sessions/dev/session.json" }],
      [{ path: "sessions/profile/session.json" }],
      [{ path: "session-alias/dev/session.json" }],
      [{ path: "bearer.txt" }],
      [{ path: "invalid.txt" }],
      [{ path: "binary.txt" }],
      [{ path: "url.txt" }],
      [{ path: "user.json" }],
      [{ name: "user.json", content: JSON.stringify({ cookies: [{ name: "session", value: "private-cookie" }], origins: [] }) }],
      [{ name: "user.json", content: JSON.stringify({ cookies: [], origins: [{ origin: "https://example.test", localStorage: [{ name: "token", value: "private-token" }] }] }) }],
      [{ name: "fixture.json", content: "x".repeat(65537) }],
      [{ name: "storage-state.json", content: "{}" }],
      [{ name: "cases.txt", content: "Bearer abcdefghijklmnopqrstuvwxyz" }],
      [{ name: "script.exe", content: "not text" }],
      Array.from({ length: 6 }, () => ({ name: "cases.txt", content: "case" }))
    ]) {
      assert.throws(() => normalizeTestingInput({ files }, repository, profile));
    }
    assert.equal(normalizeTestingInput({ files: [{ name: "fixture.json", content: '{"cookies":"synthetic"}' }] }, repository, profile).files.length, 1);
    const { dashboard, url } = await startDashboard(repository, () => {
      assert.fail("invalid inputs must not launch the executor");
    });
    try {
      const invalid = await jsonRequest(url, "/api/jobs", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request: "Validate.", mode: "validate-only", testing: { runnerId: "unknown" } })
      });
      assert.equal(invalid.response.status, 400);
      assert.match(invalid.body.error, /runnerId/);
    } finally {
      await dashboard.close();
    }
  } finally {
    rmSync(repository, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("dashboard live-test opt-out keeps local checks and persists explicit skipped gates", async () => {
  const repository = createGitRepository();
  const profilePath = join(repository, ".github", "fixlab", "repository-profile.json");
  const profile = validProfile({
    testing: { runners: [
      { id: "unit", framework: "node", workingDirectory: ".", command: { executable: "node", args: ["--test"] }, testPatterns: ["*.test.cjs"] },
      { id: "browser", framework: "playwright", workingDirectory: ".", command: { executable: "node", args: ["browser.mjs"] }, testPatterns: ["browser.mjs"] }
    ] }
  });
  delete profile.browserAutomation.testCommand;
  writeFileSync(profilePath, JSON.stringify(profile));
  let prompt;
  let launches = 0;
  const first = await startDashboard(repository, (input) => {
    launches += 1;
    prompt = stagePrompt(input.prompt);
    for (const stage of FIXLAB_STAGES) {
      input.onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|Focused unit/regression checks passed.\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  }, null, { skipLiveTest: true });
  try {
    assert.equal(inspectRepository(repository).profileReady, false);
    const status = await jsonRequest(first.url, "/api/status");
    assert.equal(status.body.skipLiveTest, true);
    assert.equal(status.body.readiness.profileReady, true);
    for (const options of [
      { mode: "playwright-only" }, { recordPlaywrightVideo: true },
      { holdForManualLiveTest: true }, { runAllUiScenarios: true },
      { testing: { runnerId: "browser" } }
    ]) {
      const rejected = await postJson(first.url, "/api/jobs", {
        request: "Fix the calculation.", mode: "fix-and-validate", ...options
      });
      assert.equal(rejected.response.status, 400);
    }
    assert.equal(launches, 0);
    const accepted = await postJson(first.url, "/api/jobs", {
      request: "Fix the calculation.", mode: "fix-and-validate", testing: { runnerId: "unit" }
    });
    assert.equal(accepted.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const { body } = await jsonRequest(first.url, "/api/job");
    assert.equal(launches, 1);
    assert.equal(body.job.status, "passed");
    assert.equal(body.job.skipLiveTest, true);
    assert.equal(body.job.testEvidence.enabled, false);
    assert.notEqual(body.job.testEvidence.reported, true);
    assert.equal(body.job.stages.reproduce.status, "passed");
    assert.equal(body.job.stages.fix.status, "passed");
    for (const stage of ["local-stack", "live-test"]) {
      assert.equal(body.job.stages[stage].status, "skipped");
      assert.match(body.job.stages[stage].message, /unverified/);
    }
    assert.match(prompt, /Do not generate or execute live-test\/browser scripts/);
    assert.match(prompt, /focused local unit and regression checks/);
    assert.doesNotMatch(prompt, /run the repository-defined live test|Use exactly that repository-approved environment|"id":"browser"/);
    const retry = await postJson(first.url, "/api/job/input", { action: "retry", details: "Repeat the focused local checks." });
    assert.equal(retry.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const retried = (await jsonRequest(first.url, "/api/job")).body.job;
    assert.equal(launches, 2);
    assert.equal(retried.status, "passed");
    assert.equal(retried.stages["local-stack"].status, "skipped");
    assert.equal(retried.stages["live-test"].status, "skipped");
  } finally {
    await first.dashboard.close();
  }
  const second = await startDashboard(repository, () => {
    throw new Error("Restoring a completed job must not run it.");
  });
  try {
    const { body } = await jsonRequest(second.url, "/api/status");
    assert.equal(body.skipLiveTest, false);
    assert.equal(body.job.skipLiveTest, true);
    assert.equal(body.job.stages["live-test"].status, "skipped");
    assert.match(stagePrompt(buildJobPrompt({
      request: "Fix the calculation.", mode: "fix-and-validate", browserEnabled: false
    })), /focused local unit and regression checks/);
  } finally {
    await second.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("disabled browser policy excludes runners and recovery guidance and does not require browser directories", async () => {
  const repository = createRepository();
  const profile = validProfile({
    testing: { runners: [
      { id: "unit", framework: "node", workingDirectory: ".", command: { executable: "node", args: ["--test"] } },
      { id: "browser", framework: "playwright", workingDirectory: ".", command: { executable: "node", args: ["browser.js"] } }
    ] }
  });
  profile.browserAutomation.enabled = false;
  profile.browserAutomation.workingDirectory = "missing-browser-directory";
  writeFileSync(join(repository, ".github", "fixlab", "repository-profile.json"), JSON.stringify(profile));
  const prompts = [];
  const { dashboard, url } = await startDashboard(repository, (input) => {
    prompts.push(stagePrompt(input.prompt));
    input.onOutput("stdout", "FIXLAB_STAGE|diagnosis|blocked|Need input\n");
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  });
  try {
    const rejected = await postJson(url, "/api/jobs", {
      request: "Check locally", mode: "validate-only", testing: { runnerId: "browser" }
    });
    assert.equal(rejected.response.status, 400);
    const started = await postJson(url, "/api/jobs", { request: "Check locally", mode: "validate-only" });
    assert.equal(started.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.doesNotMatch(prompts[0], /"id":"browser"/);
    const retry = await postJson(url, "/api/job/input", { action: "retry", details: "Retry local checks." });
    assert.equal(retry.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.doesNotMatch(prompts[1], /Check the selected target's authentication state|run the profile-defined frontend command/);
    assert.match(prompts[1], /live validation.*skip/i);
    const ended = await postJson(url, "/api/job/stop", { jobId: started.body.job.id });
    assert.equal(ended.response.status, 202, JSON.stringify(ended.body));
    assert.ok((await jsonRequest(url, "/api/status")).body.history.some((job) => job.id === started.body.job.id));
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("stopping or holding then ending a job retains failed stage outcomes", async () => {
  for (const holdFirst of [false, true]) {
    const repository = createRepository();
    const { runs, execute } = controlledExecutor();
    const { dashboard, url } = await startDashboard(repository, execute);
    try {
      const started = await postJson(url, "/api/jobs", { request: "Check failures", mode: "validate-only" });
      const id = started.body.job.id;
      runs[0].onOutput("stdout", "FIXLAB_STAGE|diagnosis|failed|Failure already recorded\n");
      await postJson(url, holdFirst ? "/api/jobs/hold" : "/api/job/stop", { jobId: id });
      runs[0].complete({ code: null, signal: "SIGTERM" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (holdFirst) {
        assert.equal((await jsonRequest(url, "/api/status")).body.held[0].status, "held");
        await postJson(url, "/api/job/stop", { jobId: id });
      }
      const history = (await jsonRequest(url, "/api/status")).body.history;
      assert.equal(history.find((job) => job.id === id).status, "failed");
      assert.equal(history.find((job) => job.id === id).stages.diagnosis.status, "failed");
    } finally {
      await dashboard.close();
      rmSync(repository, { recursive: true, force: true });
    }
  }
});

test("pytest profiles allow non-browser jobs and reject incompatible browser options", async () => {
  const repository = createRepository();
  const profile = JSON.parse(readFileSync(new URL("../examples/python-repository-profile.json", import.meta.url), "utf8"));
  writeFileSync(join(repository, ".github", "fixlab", "repository-profile.json"), JSON.stringify(profile));
  let prompt;
  const { dashboard, url } = await startDashboard(repository, (input) => {
    prompt = input.prompt;
    return { completion: new Promise(() => {}), terminate() {} };
  });
  try {
    assert.equal(inspectRepository(repository).profileReady, true);
    assert.equal(configuredTestRunners(profile, repository)[0].framework, "pytest");
    const rejected = await jsonRequest(url, "/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Validate.", mode: "playwright-only" })
    });
    assert.equal(rejected.response.status, 400);
    const accepted = await jsonRequest(url, "/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Validate.", mode: "validate-only", testing: { runnerId: "python" } })
    });
    assert.equal(accepted.response.status, 202);
    assert.equal(accepted.body.job.testEvidence.enabled, false);
    assert.match(stagePrompt(prompt), /Do not start a frontend, install Playwright/);
    assert.throws(() => configuredTestRunners({
      testing: { runners: [...profile.testing.runners, ...profile.testing.runners] }
    }, repository), /unique/);
    assert.throws(() => configuredTestRunners({
      testing: { runners: [{ ...profile.testing.runners[0], command: { executable: "python & echo", args: [] } }] }
    }, repository), /command executable/);
  } finally {
    await dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("private stage inputs cannot be silently lost on restart", async () => {
  const repository = createGitRepository();
  const first = await startDashboard(repository, ({ onOutput }) => {
    for (const stage of FIXLAB_STAGES) {
      const status = stage === "live-test" ? "blocked" : stage === "pr" ? "skipped" : "passed";
      onOutput("stdout", `FIXLAB_STAGE|${stage}|${status}|Manual confirmation is pending.\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  });
  try {
    await jsonRequest(first.url, "/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "Validate.", mode: "validate-only",
        testing: { instructions: "Private stage instructions must be resubmitted." }
      })
    });
    await first.dashboard.close();
    const second = await startDashboard(repository, () => assert.fail("missing inputs must not run"));
    try {
      const status = await jsonRequest(second.url, "/api/status");
      assert.equal(status.body.job.status, "failed");
      assert.match(status.body.job.error, /inputs expired/);
      const resumed = await jsonRequest(second.url, "/api/job/input", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry", details: "Continue validation." })
      });
      assert.equal(resumed.response.status, 409);
      assert.match(resumed.body.error, /supply those inputs again/);
      const dismissed = await jsonRequest(second.url, "/api/job/dismiss", { method: "POST" });
      assert.equal(dismissed.response.status, 202);
    } finally {
      await second.dashboard.close();
    }
  } finally {
    await first.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("stage storage rejects a linked artifact parent and read-only policies prohibit publication", () => {
  const repository = createGitRepository();
  const outside = mkdtempSync(join(tmpdir(), "fixlab-artifact-link-"));
  try {
    symlinkSync(outside, join(repository, ".git", "fixlab"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => storeScreenshots({
      repository, jobId: "linked-job", createDirectory: true
    }), /symbolic links/);
    assert.equal(existsSync(join(outside, "dashboard-artifacts")), false);
    const policy = buildJobPrompt({ request: "Validate.", mode: "validate-only", stage: "pr" });
    assert.match(policy, /do not create or update pull requests/i);
    assert.doesNotMatch(policy, /create or update an authorized draft/i);
  } finally {
    rmSync(repository, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("refreshed policy paths reject an escaping linked ancestor before creation", () => {
  const root = mkdtempSync(join(tmpdir(), "fixlab-policy-root-"));
  const outside = mkdtempSync(join(tmpdir(), "fixlab-policy-outside-"));
  try {
    symlinkSync(outside, join(root, "policies"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => resolveContainedPath(root, join("policies", "new-policy"), "Refreshed stage policies"), /outside/);
    assert.equal(existsSync(join(outside, "new-policy")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("restart regenerates default stage policies before resuming the same job", async () => {
  const repository = createGitRepository();
  const first = await startDashboard(repository, ({ onOutput }) => {
    onOutput("stdout", "FIXLAB_STAGE|intake|passed|Scoped the acceptance criteria.\n");
    return { completion: new Promise(() => {}), terminate() {} };
  });
  try {
    const submitted = await jsonRequest(first.url, "/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Validate.", mode: "validate-only" })
    });
    await first.dashboard.close();
    let resumedPrompt;
    let finishResumed;
    const second = await startDashboard(repository, ({ prompt }) => {
      resumedPrompt = prompt;
      return { completion: new Promise((resolve) => { finishResumed = resolve; }), terminate() {} };
    });
    try {
      const resumed = await jsonRequest(second.url, "/api/job/input", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retry", details: "Continue the interrupted check." })
      });
      assert.equal(resumed.response.status, 202);
      assert.equal(resumed.body.job.id, submitted.body.job.id);
      assert.match(resumedPrompt, /regenerated policy references/);
      const testingPath = JSON.parse(resumedPrompt.match(/^testing: (".*")$/mu)[1]);
      assert.equal(existsSync(testingPath), true);
      writeFileSync(join(dirname(testingPath), "recovered-capture.png"), Buffer.from("synthetic capture"));
      const currentArtifacts = await jsonRequest(second.url, `/api/playwright/artifacts?jobId=${submitted.body.job.id}`);
      assert.ok(currentArtifacts.body.artifacts.some((artifact) => artifact.name === "recovered-capture.png"));
      await postJson(second.url, "/api/job/stop", { jobId: submitted.body.job.id });
      finishResumed({ code: null, signal: "SIGTERM" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const retained = await jsonRequest(second.url, `/api/playwright/artifacts?jobId=${submitted.body.job.id}`);
      assert.ok(retained.body.artifacts.some((artifact) => artifact.name === "recovered-capture.png"));
    } finally {
      await second.dashboard.close();
    }
  } finally {
    await first.dashboard.close();
    rmSync(repository, { recursive: true, force: true });
  }
});

test("preview namespaces isolate cache, history and metrics from an existing dashboard build", async () => {
  const repository = createGitRepository();
  const directory = dirname(createCacheContext(repository).cachePath);
  mkdirSync(directory, { recursive: true });
  const originals = new Map([
    ["dashboard-jobs.json", '{"version":99,"jobs":[],"preserve":"existing history"}\n'],
    ["dashboard-metrics.json", '{"version":99,"jobs":[],"preserve":"existing metrics"}\n'],
    ["dashboard-cache.json", '{"version":99,"entries":[],"preserve":"existing cache"}\n']
  ]);
  for (const [name, content] of originals) {
    writeFileSync(join(directory, name), content);
  }
  const { dashboard, url } = await startDashboard(repository, ({ onOutput }) => {
    for (const stage of FIXLAB_STAGES) {
      onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|Verified.\n`);
    }
    return { completion: Promise.resolve({ code: 0 }), terminate() {} };
  }, undefined, { stateNamespace: "test-automatation" });
  try {
    const result = await jsonRequest(url, "/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request: "Validate the preview.", mode: "validate-only" })
    });
    assert.equal(result.response.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const namespace = dirname(createCacheContext(repository, "test-automatation").cachePath);
    for (const name of originals.keys()) {
      assert.equal(existsSync(join(namespace, name)), true, `${name} belongs in the namespace`);
    }
    assert.throws(() => createCacheContext(repository, "..\\escape"), /state namespace/);
  } finally {
    await dashboard.close();
    for (const [name, content] of originals) {
      assert.equal(readFileSync(join(directory, name), "utf8"), content);
    }
    rmSync(repository, { recursive: true, force: true });
  }
});
