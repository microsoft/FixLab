import { expect, test } from "@playwright/test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createDashboardServer } from "../dashboard/server.js";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
let repository;
let dashboard;
let baseUrl;

function executor({ onOutput }) {
  onOutput(
    "stdout",
    "Tracing the affected workflow to diagnose the reported behavior.\n"
  );
  const completion = new Promise((resolve) => {
    setTimeout(() => {
      for (const stage of [
        "intake",
        "diagnosis",
        "reproduce",
        "fix",
        "review",
        "local-stack",
        "live-test",
        "pr"
      ]) {
        onOutput("stdout", `FIXLAB_STAGE|${stage}|passed|done\n`);
      }
      onOutput(
        "stdout",
        "FIXLAB_TEST|synthetic-intercepted|intercepted|Validate the pasted screenshot with local synthetic API data.\n"
      );
      onOutput(
        "stdout",
        "Tokens ↑ 2.4m (1.9m cached, 367.4k written) • ↓ 14.8k\n"
      );
      resolve({ code: 0 });
    }, 500);
  });
  return {
    completion,
    terminate() {}
  };
}

const loadedPng = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
]).toString("base64");

const workItemLoader = async () => ({
  id: 123,
  title: "Loaded browser bug",
  state: "Active",
  workItemType: "Bug",
  webUrl:
    "https://dev.azure.com/example/Example/_workitems/edit/123",
  comments: [],
  screenshots: [
    {
      name: "123-bug.png",
      mimeType: "image/png",
      base64: loadedPng
    }
  ]
});
workItemLoader.loadMany = async () => [await workItemLoader()];
workItemLoader.loadTestCases = async () => ({
  source: "https://dev.azure.com/example/Example/_testPlans/define?planId=10&suiteId=20",
  cases: [
    { id: 42, title: "Selected create scenario", content: "ADO case 42\nAction: Create a synthetic product.\nExpected: The confirmation is shown.", referenceIds: [88] },
    { id: 43, title: "Unrelated scenario", content: "ADO case 43\nAction: Unrelated action.\nExpected: Unrelated result.", referenceIds: [99] }
  ],
  references: [
    { id: 88, content: "Selected shared parameter definition." },
    { id: 99, content: "Unrelated shared parameter definition." }
  ],
  warnings: []
});

test.beforeAll(async () => {
  repository = mkdtempSync(join(tmpdir(), "fixlab-e2e-"));
  const profileDirectory = join(repository, ".github", "fixlab");
  mkdirSync(profileDirectory, { recursive: true });
  writeFileSync(
    join(profileDirectory, "repository-profile.json"),
    JSON.stringify({
      name: "E2E repository",
      applications: {
        frontend: {
          workingDirectory: ".",
          command: "npm start",
          port: 3000,
          healthUrl: "http://127.0.0.1:3000"
        }
      },
      browserAutomation: {
        targets: {
          "hosted-dev": {
            environment: "dev",
            url: "https://app.dev.example.test",
            statusPaths: [".auth/hosted-dev/state.json"]
          }
        },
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
      environments: ["local", "dev", "sit"]
    })
  );

  dashboard = createDashboardServer({
    repository,
    packageRoot,
    executor,
    workItemLoader
  });
  await new Promise((resolve, reject) => {
    dashboard.server.once("error", reject);
    dashboard.server.listen(0, "127.0.0.1", resolve);
  });
  const address = dashboard.server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await dashboard.close();
  rmSync(repository, { recursive: true, force: true });
});

function summaryJob(id, request) {
  return {
    id, request, requestType: "bug-fix", mode: "validate-only",
    status: "blocked", targetEnvironment: "dev", browserTarget: "local",
    canResume: true, canComment: false, inputCount: 0, pendingInputCount: 0,
    stages: Object.fromEntries([
      "intake", "diagnosis", "reproduce", "fix", "review", "local-stack", "live-test", "pr"
    ].map((stage) => [stage, { status: stage === "live-test" ? "blocked" : "passed", message: "" }])),
    bugs: [], logs: [], activity: []
  };
}

test("Jobs offers recorded reports, Word drafts, Excel test cases and retained logs", async ({ page, request }) => {
  const baseline = await (await request.get(`${baseUrl}/api/status`)).json();
  const job = {
    ...summaryJob("report-job", "Investigate the empty panel."),
    workItem: { id: 42, webUrl: "https://dev.azure.com/example/project/_workitems/edit/42" },
    pullRequestLinks: ["https://github.com/example/project/pull/12"],
    logs: [{ stream: "stdout", message: "Recorded log line." }]
  };
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    ...baseline, job, queue: [], held: [], history: []
  } }));
  await page.goto(baseUrl);
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await expect(page.locator("#chat-view")).toBeHidden();
  const dimensions = await page.evaluate(() => ({
    list: document.querySelector("#jobs-view").getBoundingClientRect().width,
    workspace: document.querySelector(".workspace").getBoundingClientRect().width,
    padding: parseFloat(getComputedStyle(document.querySelector(".workspace")).paddingLeft) +
      parseFloat(getComputedStyle(document.querySelector(".workspace")).paddingRight)
  }));
  expect(dimensions.list).toBeCloseTo(dimensions.workspace - dimensions.padding, 0);
  await page.getByRole("button", { name: "View report for Investigate the empty panel." }).click();
  const dialog = page.getByRole("dialog", { name: "Job summary" });
  await expect(dialog.getByRole("link", { name: "Azure DevOps work item 42" }))
    .toHaveAttribute("href", job.workItem.webUrl);
  await expect(dialog.getByRole("link", { name: "Pull request" }))
    .toHaveAttribute("href", job.pullRequestLinks[0]);
  for (const [label, extension, marker] of [
    ["Download job report (.docx)", ".docx", "FixLab job report"],
    ["Create technical spec (.docx)", ".docx", "Technical specification draft"],
    ["Create test cases (.xlsx)", ".xlsx", "Draft - review; not a test result"]
  ]) {
    const pending = page.waitForEvent("download");
    await dialog.getByRole("button", { name: label }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(new RegExp(`${extension.replace(".", "\\.")}$`));
    const bytes = readFileSync(await download.path());
    expect(bytes.includes(Buffer.from(marker))).toBe(true);
    for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
      const length = bytes.readUInt32LE(offset + 18);
      const nameLength = bytes.readUInt16LE(offset + 26);
      const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString();
      const start = offset + 30 + nameLength + bytes.readUInt16LE(offset + 28);
      const xml = bytes.subarray(start, start + length).toString();
      const valid = await page.evaluate((text) =>
        !new DOMParser().parseFromString(text, "application/xml").querySelector("parsererror"), xml);
      expect(valid, `${name} should be valid XML`).toBe(true);
      offset = start + length;
    }
  }
  await dialog.getByRole("button", { name: "View retained logs" }).click();
  await expect(page.locator("#logs")).toContainText("Recorded log line.");
});

test("live setup fills only empty fields and saves only after review", async ({ page }) => {
  let saved = null;
  const configuration = {
    mode: "browser", appDirectory: "", appCommand: "npm run custom", port: "",
    healthUrl: "", testDirectory: "", testCommand: "", authRequired: null,
    authCommand: "", authPaths: [], proofCommand: "", apiOrigins: []
  };
  await page.route("**/api/live-test-configuration", async (route) => {
    if (route.request().method() === "POST") {
      saved = route.request().postDataJSON().configuration;
      await route.fulfill({ json: { revision: "two", configuration: saved, apiExecution: false, saved: true } });
    } else {
      await route.fulfill({ json: { revision: "one", configuration, apiExecution: false } });
    }
  });
  await page.route("**/api/live-test-discovery", (route) => route.fulfill({ json: {
    applications: [{ kind: "browser", directory: "web", command: "npm run start", port: 3000, healthUrl: "", source: "web package" }],
    runners: [{ kind: "both", directory: "web", command: "npm run test:e2e", source: "web package" }]
  } }));
  await page.goto(baseUrl);
  await page.getByRole("button", { name: "Settings & usage" }).click();
  await page.locator("#live-config-discover").click();
  await page.locator("#live-config-app-suggestion").selectOption("0");
  await page.locator("#live-config-runner-suggestion").selectOption("0");
  await page.locator("#live-config-apply").click();
  await expect(page.locator("#live-config-app-directory")).toHaveValue("web");
  await expect(page.locator("#live-config-app-command")).toHaveValue("npm run custom");
  expect(saved).toBeNull();
  await page.locator("#live-config-health").fill("http://127.0.0.1:3000");
  await page.locator("#live-config-auth-required").selectOption("no");
  await page.locator("#live-config-save").click();
  await expect(page.locator("#live-config-message")).toContainText("No sign-in or tests were run");
  expect(saved.appCommand).toBe("npm run custom");
  expect(saved.testCommand).toBe("npm run test:e2e");
});

test("branch recovery plan is reviewed before any input is sent", async ({ page, request }) => {
  const baseline = await (await request.get(`${baseUrl}/api/status`)).json();
  const job = {
    ...summaryJob("branch-recovery", "Fix the issue."),
    mode: "fix-and-validate",
    branchSyncIssue: "uncommitted"
  };
  let submissions = 0;
  await page.route("**/api/job/input", async (route) => {
    submissions += 1;
    await route.fulfill({ json: { job } });
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    ...baseline, job, queue: [], held: [], history: []
  } }));
  await page.goto(baseUrl);
  await expect(page.locator("#branch-recovery-plan")).toBeVisible();
  await page.locator("#branch-recovery-choice").selectOption("stash-plan");
  await page.locator("#branch-recovery-use").click();
  await expect(page.locator("#job-input-details")).toHaveValue(/Do not stash or change anything until I explicitly approve/);
  expect(submissions).toBe(0);
});

test("live-validation opt-out is visible and excludes browser runner choices", async ({ page, request }) => {
  const baseline = await (await request.get(`${baseUrl}/api/status`)).json();
  await page.route("**/api/status", (route) => route.fulfill({ json: {
    ...baseline, skipLiveTest: true, job: null, queue: [], held: [], history: [],
    readiness: { ...baseline.readiness, testRunners: [
      { id: "unit", framework: "node" }, { id: "browser", framework: "playwright" }
    ] }
  } }));
  await page.goto(baseUrl);
  await page.getByRole("button", { name: "+ New conversation", exact: true }).click();
  await expect(page.locator("#live-validation-policy")).toBeVisible();
  await expect(page.locator("#live-validation-policy")).toContainText("unit/regression checks still run");
  await expect(page.locator('#testing-runner option[value="unit"]')).toHaveCount(1);
  await expect(page.locator('#testing-runner option[value="browser"]')).toHaveCount(0);
});

test("job summary refreshes pinned evidence without job actions and masks sensitive log text", async ({ page, request }) => {
  const baseline = await (await request.get(`${baseUrl}/api/status`)).json();
  const state = { ...baseline, job: null, queue: [], history: [] };
  const mutations = [];
  await page.route("**/api/**", async (route) => {
    if (!["GET", "HEAD"].includes(route.request().method())) {
      mutations.push(route.request().url());
      await route.fulfill({ status: 400, json: { error: "Unexpected job action." } });
    } else {
      await route.fallback();
    }
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: state }));
  await page.goto(baseUrl);
  const button = page.getByRole("button", { name: "View summary", exact: true });
  await expect(button).toBeDisabled();
  const job = summaryJob("summary-current", "Investigate the empty panel.");
  job.stages.diagnosis.message = "Root cause: the selected mapping was not retained.";
  job.stages.fix.message = '<img id="summary-injected" src="x" onerror="window.summaryInjected=true">';
  job.logs = [
    { message: "Current retained log sentinel." },
    { message: "Authorization: Bearer synthetic-summary-credential" },
    { message: "Read https://private.example.test/diagnostic" }
  ];
  state.job = job;
  await expect(button).toBeEnabled();
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Job summary", exact: true });
  await expect(dialog).toContainText(job.stages.diagnosis.message);
  await expect(dialog).toContainText("live-test: blocked");
  await expect(dialog.locator("#summary-injected")).toHaveCount(0);
  await dialog.getByText("Recorded logs", { exact: true }).click();
  await expect(dialog.locator("pre")).toContainText("Current retained log sentinel.");
  await expect(dialog).not.toContainText("synthetic-summary-credential");
  await expect(dialog).not.toContainText("https://private.example.test");
  await expect(dialog).toContainText("[Sensitive detail omitted]");
  job.stages.diagnosis.message = "Root cause: the updated mapping evidence confirms the boundary.";
  await expect(dialog).toContainText(job.stages.diagnosis.message);
  await expect(dialog.locator("details")).toHaveAttribute("open", "");
  state.history = [structuredClone(job)];
  state.job = summaryJob("summary-next", "Unrelated next job sentinel.");
  await page.waitForResponse((response) => response.url().endsWith("/api/status"));
  await expect(dialog).toContainText("summary-current");
  await expect(dialog).not.toContainText("Unrelated next job sentinel.");
  state.readiness = { ...state.readiness, repository: "C:\\different-repository" };
  await expect(dialog).toContainText("evidence is unavailable or the repository changed");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(button).toBeFocused();
  expect(mutations).toEqual([]);
});

test("historical job summaries show missing evidence honestly and fit mobile screens", async ({ page, request }) => {
  const baseline = await (await request.get(`${baseUrl}/api/status`)).json();
  const job = summaryJob("summary-history", "Inspect an earlier investigation.");
  job.status = "passed";
  await page.route("**/api/status", (route) => route.fulfill({
    json: { ...baseline, job: null, queue: [], history: [job] }
  }));
  await page.goto(baseUrl);
  await page.getByRole("button", { name: job.request, exact: true }).click();
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await expect(page.locator("#job-lifecycle #restart-job")).toBeEnabled();
  for (const id of ["hold-job", "stop-job"]) {
    await expect(page.locator(`#${id}`)).toBeDisabled();
  }
  await expect(page.locator("#resume-held-job")).toBeHidden();
  await page.getByRole("button", { name: "View summary", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Job summary", exact: true });
  await expect(dialog).toContainText("diagnosis: passed - Not recorded");
  await expect(dialog).toContainText("Scenario: Not verified");
  await dialog.getByText("Recorded logs", { exact: true }).click();
  await expect(dialog).toContainText("No raw logs were retained for this job.");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= window.innerWidth && element.scrollWidth <= element.clientWidth;
  })).toBe(true);
  await page.getByRole("button", { name: "Close summary", exact: true }).click();
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "+ New conversation", exact: true }).click();
  await expect(page.getByRole("button", { name: "View summary", exact: true })).toBeDisabled();
});

test("selected job lifecycle controls hold, resume, stop, and restart through the server", async ({ page }) => {
  const localRepository = mkdtempSync(join(tmpdir(), "fixlab-lifecycle-e2e-"));
  const profileDirectory = join(localRepository, ".github", "fixlab");
  mkdirSync(profileDirectory, { recursive: true });
  writeFileSync(join(profileDirectory, "repository-profile.json"),
    readFileSync(join(repository, ".github", "fixlab", "repository-profile.json")));
  const runs = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const local = createDashboardServer({
    repository: localRepository, packageRoot,
    executor(input) {
      const run = { ...input };
      runs.push(run);
      return {
        completion: new Promise((resolve) => { run.complete = resolve; }),
        terminate() { run.complete({ code: null, signal: "SIGTERM" }); }
      };
    }
  });
  await new Promise((resolve) => local.server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${local.server.address().port}`;
  const confirm = async (id) => {
    await page.getByRole("button", { name: "Jobs", exact: true }).click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator(id).click();
  };
  try {
    await page.goto(url);
    await page.locator("#request").fill("First UI lifecycle job");
    await page.locator("#start-button").click();
    await expect(page.locator("#job-lifecycle")).toBeVisible();
    await page.getByRole("button", { name: "Jobs", exact: true }).click();
    expect(await page.locator("#job-lifecycle").evaluate((element) =>
      Boolean(element.closest("#chat-view")))).toBe(true);
    await expect(page.locator("#hold-job")).toBeEnabled();
    await expect(page.locator("#stop-job")).toBeVisible();
    await expect(page.locator("#resume-held-job")).toBeHidden();
    await expect(page.locator("#restart-job")).toBeDisabled();
    await confirm("#hold-job");
    await expect(page.locator("#job-status")).toContainText("held");
    await expect(page.locator("#resume-held-job")).toBeEnabled();
    await expect(page.locator("#hold-job")).toBeDisabled();
    await expect(page.locator("#restart-job")).toBeDisabled();
    await page.getByRole("button", { name: "+ New conversation", exact: true }).click();
    await expect(page.locator("#job-lifecycle")).toBeHidden();
    await page.locator("#request").fill("Second UI lifecycle job");
    await page.locator("#start-button").click();
    await expect(page.locator("#job-status")).toContainText("running");
    await page.getByRole("button", { name: "First UI lifecycle job", exact: true }).click();
    await confirm("#resume-held-job");
    await expect(page.locator("#job-status")).toContainText("queued");
    await page.getByRole("button", { name: "Second UI lifecycle job", exact: true }).click();
    await confirm("#stop-job");
    await expect(page.locator("#job-status")).toContainText("cancelled");
    await expect(page.locator("#hold-job")).toBeDisabled();
    await expect(page.locator("#stop-job")).toBeDisabled();
    await expect(page.locator("#restart-job")).toBeVisible();
    const originalSecondId = runs[1].sessionId;
    await confirm("#restart-job");
    await expect(page.locator("#job-status")).toContainText("queued");
    const status = await (await page.request.get(`${url}/api/status`)).json();
    expect(status.job.id).toBe(runs[0].sessionId);
    expect(runs[2].resume).toBe(true);
    expect(status.queue[0].id).not.toBe(originalSecondId);
    expect(status.history.find((job) => job.id === originalSecondId).status).toBe("cancelled");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.locator("#job-lifecycle").evaluate((element) =>
      element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await local.close();
    rmSync(localRepository, { recursive: true, force: true });
  }
});

test("View screenshots shows full images, handles empty evidence, and ignores stale job responses without running work", async ({ page, request }) => {
  const baseline = await (await request.get(`${baseUrl}/api/status`)).json();
  const first = summaryJob("image-first", "Inspect first screenshot job");
  const second = summaryJob("image-second", "Inspect second screenshot job");
  const state = { ...baseline, job: first, queue: [], held: [], history: [second] };
  const mutations = [];
  let png;
  let deferFirst = false;
  let releaseFirst;
  const artifactUrl = `/api/playwright/artifacts/${"a".repeat(24)}`;
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "GET") {
      mutations.push(route.request().url());
      await route.fulfill({ status: 400, json: { error: "Viewing evidence must not start work." } });
    } else { await route.fallback(); }
  });
  await page.route("**/api/status", (route) => route.fulfill({ json: state }));
  await page.context().route(`**${artifactUrl}`, (route) =>
    route.fulfill({ contentType: "image/png", body: png }));
  await page.route("**/api/playwright/artifacts?**", async (route) => {
    const firstJob = new URL(route.request().url()).searchParams.get("jobId") === first.id;
    if (firstJob && deferFirst) { await new Promise((resolve) => { releaseFirst = resolve; }); }
    await route.fulfill({ json: {
      artifacts: firstJob && png ? [{
        id: "a".repeat(24), name: "full-page.png", relativePath: "test-results/full-page.png",
        kind: "image", mimeType: "image/png", url: artifactUrl
      }] : []
    } });
  });
  await page.goto(baseUrl);
  await expect(page.locator("#job-screenshots-open")).toBeEnabled();
  png = await page.screenshot({ fullPage: true });
  await page.locator("#job-screenshots-open").click();
  await expect(page.locator("#details-view")).toBeVisible();
  const image = page.locator("#playwright-evidence-list img");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
  const originalHeight = await image.evaluate((element) => element.naturalHeight);
  const newTab = page.waitForEvent("popup");
  await page.locator("#playwright-evidence-list a").click();
  const popup = await newTab;
  await expect.poll(() => popup.locator("img").evaluate((element) => element.naturalHeight)).toBe(originalHeight);
  await popup.close();
  first.browserAttempt = 1;
  const priorPng = png;
  png = null;
  await expect(image).toHaveCount(0);
  await expect(page.locator("#playwright-evidence-guidance")).toContainText("No safe screenshot or video");
  first.browserAttempt = 2;
  png = priorPng;
  await expect(image).toBeVisible();
  deferFirst = true;
  await page.locator("#playwright-evidence-refresh").click();
  await expect.poll(() => Boolean(releaseFirst)).toBe(true);
  await page.getByRole("button", { name: second.request, exact: true }).click();
  await page.locator("#job-screenshots-open").click();
  await expect(page.locator("#playwright-evidence-guidance")).toContainText("No safe screenshot or video");
  const staleResponse = page.waitForResponse((response) =>
    response.url().includes(`jobId=${first.id}`));
  deferFirst = false;
  releaseFirst();
  await (await staleResponse).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(image).toHaveCount(0);
  await expect(page.locator("#playwright-evidence-guidance")).toContainText("No safe screenshot or video");
  await page.getByRole("button", { name: "+ New conversation", exact: true }).click();
  await expect(page.locator("#job-screenshots-open")).toBeDisabled();
  expect(mutations).toEqual([]);
});

test("live-site selection sends the same application and environment to testing and sign-in", async ({ page }) => {
  let submitted;
  let connection;
  await page.route("**/api/jobs", async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 400, json: { error: "Captured target; no live test started." } });
  });
  await page.route("**/api/playwright/status?**", async (route) => {
    await route.fulfill({ json: { configured: true, ready: false, running: false, paths: [], error: "", lastResult: null } });
  });
  await page.route("**/api/playwright/connect?**", async (route) => {
    connection = new URL(route.request().url()).searchParams;
    await route.fulfill({ json: { configured: true, ready: false, running: true, paths: [], error: "", lastResult: null } });
  });
  await page.goto(baseUrl);
  await page.getByText("Run options", { exact: true }).click();
  await page.getByLabel("Application to test", { exact: true }).selectOption("hosted-dev");
  await expect(page.getByLabel("Validation environment", { exact: true })).toHaveValue("dev");
  await expect(page.getByLabel("Playwright validation only", { exact: true })).toBeChecked();
  await page.getByLabel("Bug or required enhancement").fill("Validate the deployed search page.");
  await page.getByRole("button", { name: /Start job|Add to queue/ }).click();
  await expect(page.locator("#form-error")).toHaveText("Captured target; no live test started.");
  expect(submitted.browserTarget).toBe("hosted-dev");
  expect(submitted.targetEnvironment).toBe("dev");
  expect(submitted.mode).toBe("playwright-only");
  await page.getByRole("button", { name: "Connections", exact: true }).click();
  await page.locator("#playwright-connect").click();
  await expect.poll(() => connection?.get("browserTarget")).toBe("hosted-dev");
  expect(connection.get("targetEnvironment")).toBe("dev");
});

test("accepted environment retries synchronize testing and sign-in selectors", async ({ page, request }) => {
  const baseline = await (await request.get(`${baseUrl}/api/status`)).json();
  const job = {
    ...summaryJob("target-retry", "Retry the deployed scenario"),
    mode: "playwright-only", browserTarget: "hosted-sit", targetEnvironment: "sit"
  };
  const state = {
    ...baseline, job, queue: [], held: [], history: [],
    readiness: {
      ...baseline.readiness,
      browserTargets: [
        ...baseline.readiness.browserTargets,
        { id: "hosted-sit", environment: "sit", url: "https://app.sit.example.test" }
      ]
    }
  };
  let connection;
  await page.route("**/api/status", (route) => route.fulfill({ json: state }));
  await page.route("**/api/job/input", async (route) => {
    expect(route.request().postDataJSON().details).toBe("use dev");
    Object.assign(job, { status: "running", canResume: false, browserTarget: "hosted-dev", targetEnvironment: "dev" });
    await route.fulfill({ status: 202, json: { job, queued: false } });
  });
  await page.route("**/api/playwright/status?**", (route) =>
    route.fulfill({ json: { configured: true, ready: false, running: false, paths: [] } }));
  await page.route("**/api/playwright/connect?**", async (route) => {
    connection = new URL(route.request().url()).searchParams;
    await route.fulfill({ json: { configured: true, ready: false, running: true, paths: [] } });
  });
  await page.goto(baseUrl);
  await page.getByText("Run options", { exact: true }).click();
  await page.getByLabel("Application to test", { exact: true }).selectOption("hosted-sit");
  await expect(page.getByLabel("Validation environment", { exact: true })).toHaveValue("sit");
  await page.locator("#job-input-action").selectOption("retry");
  await page.locator("#job-input-details").fill("use dev");
  await page.locator("#job-input-submit").click();
  await expect(page.getByLabel("Application to test", { exact: true })).toHaveValue("hosted-dev");
  await expect(page.getByLabel("Validation environment", { exact: true })).toHaveValue("dev");
  await page.getByRole("button", { name: "Connections", exact: true }).click();
  await page.locator("#playwright-connect").click();
  await expect.poll(() => connection?.get("browserTarget")).toBe("hosted-dev");
  expect(connection.get("targetEnvironment")).toBe("dev");
});

test("dashboard opens a light chat workspace and preserves drafts across navigation on desktop and mobile", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(baseUrl);
  await expect(page.locator("#sidebar-repository")).toHaveText("E2E repository");
  await expect(page.getByRole("heading", { name: "What are we working on?" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Message FixLab" })).toBeVisible();
  expect(await page.locator("html").evaluate((element) => getComputedStyle(element).colorScheme)).toBe("light");
  await expect(page.locator("#workspace-tools")).toBeHidden();
  await expect(page.getByLabel("Review focus")).toBeHidden();
  await expect(page.getByLabel("Testing guidance")).toBeHidden();
  const draft = page.getByLabel("Bug or required enhancement");
  await draft.fill("Keep this draft when inspecting repository settings.");
  await page.getByRole("button", { name: "Settings & usage", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Repository onboarding" })).toBeVisible();
  await page.getByRole("button", { name: "Back to chat" }).click();
  await expect(draft).toHaveValue("Keep this draft when inspecting repository settings.");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Menu", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Settings & usage", exact: true })).toBeHidden();
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "Connections", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Playwright authentication" })).toBeVisible();
  await page.getByRole("button", { name: "Back to chat" }).click();
  await expect(draft).toHaveValue("Keep this draft when inspecting repository settings.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test("live-test Settings save explicit access and keep unsaved edits until reload", async ({ page }) => {
  const original = JSON.parse(await (await page.request.get(`${baseUrl}/api/browser-settings`)).text());
  try {
    await page.goto(baseUrl);
    await page.getByRole("button", { name: "Settings & usage", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Live-test access", exact: true })).toBeVisible();
    await page.getByLabel("DEV test access", { exact: true }).selectOption("updates");
    await page.getByLabel("DEV approved API bases (one per line)", { exact: true }).fill("https://api.dev.example.test/v1/");
    await page.getByRole("button", { name: "Save live-test settings", exact: true }).click();
    await expect(page.locator("#live-access-message")).toContainText("saved for this repository");
    const saved = await (await page.request.get(`${baseUrl}/api/browser-settings`)).json();
    expect(saved.writeScopes.dev.enabled).toBe(true);
    await page.getByLabel("DEV live UI address", { exact: true }).fill("https://unsaved.example.test");
    await page.getByRole("button", { name: "Back to chat" }).click();
    await page.getByRole("button", { name: "Settings & usage", exact: true }).click();
    await expect(page.getByLabel("DEV live UI address", { exact: true })).toHaveValue("https://unsaved.example.test");
    await page.getByRole("button", { name: "Reload settings", exact: true }).click();
    await expect(page.getByLabel("DEV live UI address", { exact: true })).toHaveValue("https://app.dev.example.test");
    await expect(page.getByLabel("DEV test access", { exact: true })).toHaveValue("updates");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    const profilePath = join(repository, ".github", "fixlab", "repository-profile.json");
    const profile = JSON.parse(readFileSync(profilePath, "utf8"));
    profile.browserAutomation.dataSafety.browserWrites = original.writeScopes;
    writeFileSync(profilePath, JSON.stringify(profile));
  }
});

test("dashboard exposes repository readiness through the running server", async ({
  page,
  request
}) => {
  const response = await request.get(`${baseUrl}/api/status`);

  expect(response.ok()).toBeTruthy();
  const body = await response.json();
  expect(body.readiness.repositoryReady).toBe(true);
  expect(body.readiness.profileReady).toBe(true);
  expect(body.readiness.profileName).toBe("E2E repository");
  expect(body.readiness.environments).toEqual(["local", "dev", "sit"]);

  await page.goto(baseUrl);
  await expect(page.locator("#target-environment option")).toHaveText([
    "Profile default",
    "LOCAL",
    "DEV",
    "SIT"
  ]);
  await page.getByText("Run options", { exact: true }).click();
  await expect(
    page.locator('input[name="recordPlaywrightVideo"]')
  ).toBeVisible();
});

test("dashboard exposes multi-bug intake and resumable user input", async ({
  page
}) => {
  await page.goto(baseUrl);

  await page.getByRole("button", { name: "Connections", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Playwright authentication" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Check status" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Connect Playwright" })
  ).toBeDisabled();
  await page.getByRole("button", { name: "Settings & usage", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Repository onboarding" })
  ).toBeVisible();
  await page
    .getByLabel("Azure DevOps organization")
    .fill("example");
  await page.getByLabel("Azure DevOps project").fill("Example");
  await page
    .getByRole("button", { name: "Save onboarding settings" })
    .click();
  await expect(page.locator("#onboarding-message")).toContainText(
    "Numeric bug loading is ready"
  );
  await expect(page.getByText("Workflow statistics")).toBeVisible();
  await page.getByRole("button", { name: "Run details", exact: true }).click();
  await expect(page.locator("#chat-job-details")).toBeHidden();
  await expect(page.getByRole("button", { name: "View screenshots" })).toBeDisabled();
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByText("Run options", { exact: true }).click();
  await expect(
    page.getByLabel("Playwright validation only")
  ).toBeVisible();
  await expect(page.getByLabel("Create a separate PR per bug")).not.toBeChecked();
  await expect(
    page.getByLabel("Run UI tests for all scenarios at the end")
  ).not.toBeChecked();
  await expect(
    page.getByLabel("Hold after Playwright for manual local testing")
  ).not.toBeChecked();
  await page.getByText("Intake options", { exact: true }).click();
  await page.getByLabel("Load from Azure DevOps").check();
  await expect(page.getByText("Load bugs")).toBeVisible();
  await expect(
    page.getByPlaceholder("123, 456, or one URL/ID per line")
  ).toBeVisible();
  await page
    .getByPlaceholder("123, 456, or one URL/ID per line")
    .fill("123");
  await page.getByRole("button", { name: "Load bugs" }).click();
  await page.getByText("Screenshots (optional)", { exact: true }).click();
  await expect(page.locator("#screenshot-list")).toContainText("123-bug.png");
  await expect(page.getByText("1 image(s)")).toBeVisible();
  await expect(page.getByText("Continue this job")).toBeHidden();
});

test("dashboard accepts pasted images and records exact usage metrics", async ({
  page,
  request
}) => {
  await page.goto(baseUrl);
  await page.getByText("Screenshots (optional)", { exact: true }).click();
  const requestField = page.getByLabel("Bug or required enhancement");
  const textPastePrevented = await requestField.evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", "ordinary text");
    return !element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer
      })
    );
  });

  expect(textPastePrevented).toBe(false);

  const imagePastePrevented = await page.locator("body").evaluate((element) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(
        [
          new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
          ])
        ],
        "clipboard.png",
        { type: "image/png" }
      )
    );
    return !element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer
      })
    );
  });
  expect(imagePastePrevented).toBe(true);
  await expect(page.locator("#screenshot-list")).toContainText("clipboard.png");
  await expect(page.locator("#screenshot-message")).toHaveText(
    "1 pasted screenshot(s) attached. 1 of 5 selected."
  );

  await requestField.fill("Validate pasted screenshot");
  await page.getByRole("button", { name: "Start job" }).click();
  await expect(page.locator("#chat-thread .user-message")).toContainText("Validate pasted screenshot");
  await page.getByRole("button", { name: "Run details", exact: true }).click();
  await expect(page.locator(".stage.inferred strong")).toHaveText("diagnosis");
  await expect(page.locator(".stage.inferred")).toContainText("active now");
  await expect(page.locator("#job-status")).toContainText(
    "passed · bug-fix"
  );
  await expect(page.locator("#test-evidence")).toHaveClass(/reported/);
  await expect(page.locator("#test-evidence-scenario")).toContainText(
    "Validate the pasted screenshot"
  );
  await expect(page.locator("#test-data-source")).toHaveText(
    "Data: Synthetic Intercepted"
  );
  await expect(page.locator("#test-mutation-mode")).toHaveText(
    "Mutations: Intercepted"
  );

  const jobResponse = await request.get(`${baseUrl}/api/job`);
  const job = (await jobResponse.json()).job;
  expect(job.screenshots).toHaveLength(1);
  expect(job.usage).toEqual({
    reported: true,
    inputTokens: 2_400_000,
    cachedInputTokens: 1_900_000,
    cacheWriteTokens: 367_400,
    outputTokens: 14_800,
    cacheReusePercent: 79.2
  });

  const metricsResponse = await request.get(
    `${baseUrl}/api/metrics?period=24h`
  );
  const metrics = (await metricsResponse.json()).metrics;
  expect(metrics.queued).toBe(1);
  expect(metrics.bugs).toBe(0);
  expect(metrics.completed).toBe(1);
  expect(metrics.totalInputTokens).toBe(2_400_000);
  expect(metrics.totalCachedInputTokens).toBe(1_900_000);
  expect(metrics.totalCacheWriteTokens).toBe(367_400);
  expect(metrics.totalOutputTokens).toBe(14_800);
  expect(metrics.cacheReusePercent).toBe(79.2);
  await page.getByRole("button", { name: "Settings & usage", exact: true }).click();
  await expect(page.getByText("79.2%")).toBeVisible();
  await expect(page.locator(".metrics").getByText("2,400,000")).toBeHidden();
  await expect(page.locator("#job-usage")).toContainText("2,400,000 input");
});

test("dashboard keeps review and testing files separate and displays reported token usage", async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByLabel("Bug or required enhancement").fill("Validate the empty state using supplied scenarios.");
  await page.getByText("Review instructions (optional)", { exact: true }).click();
  await page.getByLabel("Review focus").fill("Review the empty-state boundary.");
  await page.getByText("Test instructions and reusable files (optional)", { exact: true }).click();
  await page.getByLabel("Testing guidance").fill("Assert that no rows are shown.");
  await page.locator("#test-files").setInputFiles({
    name: "cases.feature", mimeType: "text/plain",
    buffer: Buffer.from("Scenario: empty state\nThen no rows are shown\n")
  });
  const submitted = page.waitForRequest((request) =>
    request.method() === "POST" && request.url().endsWith("/api/jobs")
  );
  await page.getByRole("button", { name: "Start job", exact: true }).click();
  const payload = (await submitted).postDataJSON();
  expect(payload.request).not.toContain("Review the empty-state boundary.");
  expect(payload.testing.review).toBe("Review the empty-state boundary.");
  expect(payload.testing.files).toHaveLength(1);
  expect(payload.testing.files[0].content).toContain("Scenario: empty state");
  await expect(page.locator("#job-usage")).toContainText("Runtime-reported tokens: 2,400,000 input");
  await expect(page.locator("#job-usage")).toContainText("Supplied test files: 1");
  await expect(page.locator("#review-instructions")).toHaveValue("");
  await expect(page.locator("#testing-instructions")).toHaveValue("");
  await expect(page.locator("#form-error")).toBeEmpty();
});

test("dashboard reads optional ADO cases, submits only selected specifications and blocks failed automatic imports", async ({ page }) => {
  await page.goto(baseUrl);
  await page.getByText("Test instructions and reusable files (optional)", { exact: true }).click();
  const source = page.getByLabel("ADO test-case ID or test-suite link (optional)");
  await source.fill("https://example.visualstudio.com/Example/_testPlans/define?planId=10&suiteId=20");
  await page.getByRole("button", { name: "Read ADO test cases", exact: true }).click();
  await expect(page.locator("#ado-test-message")).toContainText("2 case(s) read; 2 selected");
  await page.getByLabel("#43 Unrelated scenario", { exact: true }).uncheck();
  await expect(page.locator("#ado-test-message")).toContainText("1 selected");
  await page.getByLabel("Bug or required enhancement").fill("Validate the create confirmation.");
  const posted = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/jobs"));
  await page.locator("#start-button").click();
  const payload = (await posted).postDataJSON();
  expect(payload.request).toBe("Validate the create confirmation.");
  expect(payload.testing.files).toHaveLength(1);
  expect(payload.testing.files[0].name).toBe("ado-test-cases.md");
  expect(payload.testing.files[0].content).toContain("ADO case 42");
  expect(payload.testing.files[0].content).not.toContain("ADO case 43");
  expect(payload.testing.files[0].content).toContain("Selected shared parameter definition.");
  expect(payload.testing.files[0].content).not.toContain("Unrelated shared parameter definition.");
  await expect(source).toHaveValue("");
  await expect(page.locator("#ado-test-cases")).toBeEmpty();

  let newJobs = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/jobs")) {
      newJobs += 1;
    }
  });
  await page.route("**/api/azure-devops/test-cases", (route) => route.fulfill({
    status: 400, contentType: "application/json",
    body: JSON.stringify({ error: "ADO returned HTTP 403. Verify test access." })
  }));
  await source.fill("https://example.visualstudio.com/Example/_workitems/edit/99");
  await page.getByLabel("Bug or required enhancement").fill("Do not start if required specifications cannot be read.");
  await page.locator("#start-button").click();
  await expect(page.locator("#ado-test-message")).toContainText("HTTP 403");
  await expect(page.locator("#form-error")).toContainText("HTTP 403");
  expect(newJobs).toBe(0);
  await page.getByRole("button", { name: "Clear ADO cases", exact: true }).click();
  await expect(source).toHaveValue("");
  await page.unroute("**/api/azure-devops/test-cases");
  await source.fill("https://example.visualstudio.com/Example/_workitems/edit/42");
  const automatic = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/jobs"));
  await page.locator("#start-button").click();
  const automaticPayload = (await automatic).postDataJSON();
  expect(automaticPayload.testing.files[0].content).toContain("ADO case 42");
  await expect(source).toHaveValue("");
});

test("dashboard lets users select active and queued job roadmaps", async ({
  page
}) => {
  await page.route("**/api/status", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        readiness: {
          repository: "C:\\repo",
          repositoryReady: true,
          profileReady: true,
          profileName: "Queued jobs",
          error: null
        },
        job: {
          id: "active-job",
          request: "Active bug",
          requestType: "bug-fix",
          status: "running",
          durationMs: 1000,
          stages: Object.fromEntries(
            [
              "intake",
              "diagnosis",
              "reproduce",
              "fix",
              "review",
              "local-stack",
              "live-test",
              "pr"
            ].map((stage) => [
              stage,
              { status: "pending", message: "" }
            ])
          ),
          bugs: [],
          logs: [{ message: "Diagnosing the active bug." }],
          canComment: true,
          canResume: false,
          inputCount: 0,
          pendingInputCount: 0
        },
        queue: [
          {
            id: "queued-job",
            position: 1,
            request:
              "Queued bug with enough reproduction details to require a compact preview in the job list while preserving the full text behind an explicit expand control for users who need to inspect all of the supplied evidence.",
            requestType: "bug-fix",
            mode: "playwright-only",
            status: "queued",
            bugCount: 1,
            screenshotCount: 0,
            stages: Object.fromEntries(
              [
                "intake",
                "diagnosis",
                "reproduce",
                "fix",
                "review",
                "local-stack",
                "live-test",
                "pr"
              ].map((stage) => [
                stage,
                { status: "pending", message: "" }
              ])
            ),
            bugs: []
          }
        ],
        history: [
          {
            id: "completed-job",
            request: "Completed bug",
            requestType: "bug-fix",
            status: "passed",
            durationMs: 2000,
            stages: Object.fromEntries(
              [
                "intake",
                "diagnosis",
                "reproduce",
                "fix",
                "review",
                "local-stack",
                "live-test",
                "pr"
              ].map((stage) => [
                stage,
                { status: "passed", message: "done" }
              ])
            ),
            bugs: [],
            logs: [],
            canComment: false,
            canResume: true,
            inputCount: 0,
            pendingInputCount: 0
          }
        ]
      })
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(page.locator("#chat-thread .user-message")).toContainText("Active bug");
  await page.locator("#chat-job-details > summary").click();
  const conversation = await page.locator("#chat-view").boundingBox();
  const details = await page.locator("#chat-job-details").boundingBox();
  const jobs = await page.locator("#jobs-view").boundingBox();
  expect(details.x).toBeCloseTo(conversation.x, 0);
  expect(details.width).toBeCloseTo(conversation.width, 0);
  expect(conversation.y).toBeGreaterThanOrEqual(details.y + details.height - 1);
  expect(jobs.x).toBeGreaterThanOrEqual(details.x + details.width);
  expect(jobs.y).toBeCloseTo(details.y, 0);
  await page.getByRole("button", { name: "Jobs", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Waiting #1/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Recent · passed/ })).toBeVisible();
  const queuedText = page.locator(".job-row").filter({
    has: page.getByRole("button", { name: /Waiting #1/ })
  });
  await expect(queuedText).not.toHaveClass(/expanded/);
  await page.getByRole("button", { name: "Expand bug text for Waiting #1" }).click();
  await expect(queuedText).toHaveClass(/expanded/);
  await expect(
    page.getByRole("button", { name: "Collapse bug text for Waiting #1" })
  ).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: /^Waiting #1 ·/ }).click();
  await expect(page.locator("#job-status")).toContainText("queued · bug-fix");
  await expect(page.locator(".stage.pending")).toHaveCount(8);
  await page.getByRole("button", { name: /^Current ·/ }).click();
  await expect(page.locator(".stage.inferred strong")).toHaveText("diagnosis");
  await page.getByRole("button", { name: /Recent · passed/ }).click();
  await expect(page.locator("#job-status")).toContainText("passed · bug-fix");
  await expect(page.locator(".stage.passed")).toHaveCount(8);
  await page.getByRole("button", { name: "+ New conversation", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What are we working on?" })).toBeVisible();
  await expect(page.locator("#chat-thread")).toBeEmpty();
  await expect(page.locator("#job-input-panel")).toBeHidden();
  await page.waitForResponse((response) => response.url().endsWith("/api/status"));
  await expect(page.locator("#chat-thread")).toBeEmpty();
  await expect(page.locator("#job-input-panel")).toBeHidden();
  await page.getByRole("button", { name: "Active bug", exact: true }).click();
  await expect(page.locator("#chat-thread .user-message")).toHaveText("YouActive bug");
  await expect(page.getByRole("heading", { name: "Add comment to current job" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 900 });
  const mobileConversation = await page.locator("#chat-view").boundingBox();
  const mobileDetails = await page.locator("#chat-job-details").boundingBox();
  const mobileJobs = await page.locator("#jobs-view").boundingBox();
  expect(mobileDetails.x).toBeCloseTo(mobileConversation.x, 0);
  expect(mobileDetails.width).toBeCloseTo(mobileConversation.width, 0);
  expect(mobileConversation.y).toBeGreaterThanOrEqual(mobileDetails.y + mobileDetails.height - 1);
  expect(mobileJobs.y).toBeGreaterThanOrEqual(mobileConversation.y + mobileConversation.height - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("dashboard clears the bug input after adding a job to the queue", async ({
  page
}) => {
  const activeJob = {
    id: "active-job",
    request: "Active bug",
    requestType: "bug-fix",
    mode: "validate-only",
    status: "running",
    stages: {},
    bugs: [],
    logs: [],
    canComment: true,
    canResume: false,
    inputCount: 0,
    pendingInputCount: 0
  };
  let submittedRequest;
  await page.route("**/api/status", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        readiness: {
          repository: "C:\\repo",
          repositoryReady: true,
          profileReady: true,
          profileName: "Queued submission",
          error: null
        },
        job: activeJob,
        queue: [],
        history: []
      })
    });
  });
  await page.route("**/api/jobs", async (route) => {
    submittedRequest = route.request().postDataJSON().request;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        job: activeJob,
        queued: true,
        queuedJob: {
          id: "queued-job",
          position: 1,
          request: submittedRequest,
          requestType: "bug-fix",
          mode: "validate-only",
          status: "queued",
          bugCount: 0,
          screenshotCount: 0,
          stages: {}
        },
        queue: [
          {
            id: "queued-job",
            position: 1,
            request: submittedRequest,
            requestType: "bug-fix",
            mode: "validate-only",
            status: "queued",
            bugCount: 0,
            screenshotCount: 0,
            stages: {}
          }
        ],
        history: []
      })
    });
  });

  await page.goto(baseUrl);
  const requestField = page.getByLabel("Bug or required enhancement");
  await requestField.fill("Queue this bug and clear the form.");
  await page.getByRole("button", { name: "Add to queue" }).click();

  await expect.poll(() => submittedRequest).toBe(
    "Queue this bug and clear the form."
  );
  await expect(requestField).toHaveValue("");
  await expect(requestField).toBeFocused();
});

test("dashboard explains how to resume a failed job and release the queue", async ({
  page
}) => {
  let dismissed = false;
  const failedJob = {
    id: "failed-job",
    status: "failed",
    request: "Validate the current pull request.",
    requestType: "bug-fix",
    mode: "validate-only",
    error: "The runtime prerequisite is unavailable.",
    stages: {},
    bugs: [],
    logs: [],
    canResume: true,
    canComment: false,
    inputCount: 0,
    pendingInputCount: 0
  };
  await page.route("**/api/status", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        readiness: {
          repository: "C:\\repo",
          repositoryReady: true,
          profileReady: true,
          profileName: "Failed job guidance",
          error: null
        },
        job: failedJob,
        queue: [
          {
            id: "queued-job",
            position: 1,
            request: "Validate the next pull request.",
            requestType: "bug-fix",
            mode: "validate-only",
            status: "queued",
            bugCount: 0,
            screenshotCount: 0,
            stages: {}
          }
        ],
        history: []
      })
    });
  });
  await page.route("**/api/job/dismiss", async (route) => {
    dismissed = true;
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        job: {
          id: "queued-job",
          status: "running",
          request: "Validate the next pull request.",
          requestType: "bug-fix",
          mode: "validate-only",
          stages: {},
          bugs: [],
          logs: [],
          canResume: false,
          canComment: true,
          inputCount: 0,
          pendingInputCount: 0
        },
        dismissedJob: failedJob,
        queue: [],
        history: [failedJob]
      })
    });
  });

  await page.goto(baseUrl);

  await expect(page.getByRole("heading", { name: "Retry or correct this job" })).toBeVisible();
  await expect(page.locator("#job-input-guidance")).toContainText(
    "choose Retry with the available prerequisite"
  );
  await expect(page.locator("#job-input-guidance")).toContainText(
    "dismiss it as failed"
  );
  await expect(page.getByRole("button", { name: "Resume FixLab" })).toBeVisible();
  await page.getByRole("button", { name: "+ New conversation", exact: true }).click();
  await expect(page.locator("#form-error")).toBeEmpty();
  await page.waitForResponse((response) => response.url().endsWith("/api/status"));
  await expect(page.locator("#form-error")).toBeEmpty();
  await page.getByRole("button", { name: "Validate the current pull request.", exact: true }).click();
  await expect(page.locator("#form-error")).toContainText("The runtime prerequisite is unavailable.");
  const dismissButton = page.getByRole("button", {
    name: "Dismiss failed job and continue queue"
  });
  await expect(dismissButton).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await dismissButton.click();
  await expect.poll(() => dismissed).toBe(true);
  await expect(page.locator("#job-input-message")).toContainText(
    "next queued job has started"
  );
});

test("dashboard retries a blocked Playwright gate without shell input", async ({
  page
}) => {
  let submittedInput;
  const blockedJob = {
    id: "blocked-job",
    request: "Validate grouped details",
    requestType: "bug-fix",
    status: "blocked",
    durationMs: 1000,
    stages: Object.fromEntries(
      [
        "intake",
        "diagnosis",
        "reproduce",
        "fix",
        "review",
        "local-stack",
        "live-test",
        "pr"
      ].map((stage) => [
        stage,
        {
          status:
            stage === "live-test"
              ? "blocked"
              : stage === "pr"
                ? "skipped"
                : "passed",
          message: ""
        }
      ])
    ),
    bugs: [],
    logs: [],
    canComment: false,
    canResume: true,
    inputCount: 0,
    pendingInputCount: 0
  };
  await page.route("**/api/status", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        readiness: {
          repository: "C:\\repo",
          repositoryReady: true,
          profileReady: true,
          profileName: "Blocked live test",
          error: null
        },
        job: blockedJob,
        queue: [],
        history: []
      })
    });

  });
  await page.route("**/api/job/input", async (route) => {
    submittedInput = route.request().postDataJSON();
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        job: {
          ...blockedJob,
          status: "running",
          canResume: false
        },
        queued: false
      })
    });
  });

  await page.goto(baseUrl);
  await expect(
    page.getByRole("button", { name: "Skip Playwright live test" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Retry Playwright live test" }).click();
  expect(submittedInput.action).toBe("retry");
  expect(submittedInput.details).toContain(
    "profile-defined browser and test command"
  );
  expect(submittedInput.details).toContain("save at least one");
  expect(submittedInput.details).toContain("Do not skip");
});

test("dashboard exposes explicit pull-request approval when validation is complete", async ({
  page
}) => {
  let submittedInput;
  const blockedJob = {
    id: "pr-ready-job",
    request: "Create the validated pull request",
    requestType: "bug-fix",
    status: "blocked",
    durationMs: 1000,
    pullRequestReadiness: {
      status: "approval-required",
      ready: true,
      message: "Approval is required before creating the pull request."
    },
    stages: Object.fromEntries(
      [
        "intake",
        "diagnosis",
        "reproduce",
        "fix",
        "review",
        "local-stack",
        "live-test",
        "pr"
      ].map((stage) => [
        stage,
        {
          status: stage === "pr" ? "blocked" : "passed",
          message: ""
        }
      ])
    ),
    bugs: [
      {
        id: "17032997",
        title: "Validated bug",
        outcome: "fixed",
        owner: "application",
        summary: "Focused fix passed."
      }
    ],
    logs: [],
    canComment: false,
    canResume: true,
    inputCount: 0,
    pendingInputCount: 0
  };
  await page.route("**/api/status", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        readiness: {
          repository: "C:\\repo",
          repositoryReady: true,
          profileReady: true,
          profileName: "PR-ready job",
          error: null
        },
        job: blockedJob,
        queue: [],
        history: []
      })
    });
  });
  await page.route("**/api/job/input", async (route) => {
    submittedInput = route.request().postDataJSON();
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        job: {
          ...blockedJob,
          status: "running",
          canResume: false
        },
        queued: false
      })
    });
  });

  await page.goto(baseUrl);
  await expect(
    page.getByRole("button", { name: "Approve and create PR" })
  ).toBeVisible();
  await expect(page.locator("#job-input-guidance")).toContainText(
    "All required validation gates passed"
  );
  await page.getByRole("button", { name: "Approve and create PR" }).click();
  await expect.poll(() => submittedInput).toBeTruthy();
  expect(submittedInput.action).toBe("continue");
  expect(submittedInput.details).toContain("explicitly approve");
});
