import { buildAdoTestFile } from "./test-specifications.js";
import { jobSummarySections, summaryText } from "./job-summary.js";
import { createJobWordDocument, createTestCaseWorkbook, relatedJobLinks } from "./office-documents.js";

const stageNames = [
  "intake",
  "diagnosis",
  "reproduce",
  "fix",
  "review",
  "local-stack",
  "live-test",
  "pr"
];

for (const panel of document.querySelectorAll("[data-area]")) {
  const target = document.getElementById(panel.dataset.area);
  if (panel.id === "job-input-panel") {
    target.prepend(panel);
  } else {
    target.append(panel);
  }
}

const chatView = document.querySelector("#chat-view");
const workspaceTools = document.querySelector("#workspace-tools");
const jobOverview = document.querySelector("#job-overview");
const chatJobDetails = document.querySelector("#chat-job-details");
const chatThread = document.querySelector("#chat-thread");
const chatWelcome = document.querySelector("#chat-welcome");
const conversationState = document.querySelector("#conversation-state");
const conversationTitle = document.querySelector("#conversation-state-title");
const conversationDetail = document.querySelector("#conversation-state-detail");
const sidebarConversations = document.querySelector("#sidebar-conversations");
const workspaceNavigation = [...document.querySelectorAll(".workspace-navigation button")];
let composingNewConversation = false;
let conversationSignature = "";
let sidebarSignature = "";
const summaryButton = document.querySelector("#job-summary-open");
const screenshotsButton = document.querySelector("#job-screenshots-open");
const lifecyclePanel = document.querySelector("#job-lifecycle");
const lifecycleMessage = document.querySelector("#lifecycle-message");
const holdJobButton = document.querySelector("#hold-job");
const resumeHeldJobButton = document.querySelector("#resume-held-job");
const stopJobButton = document.querySelector("#stop-job");
const restartJobButton = document.querySelector("#restart-job");
let heldJobs = [];
let queuedJobIds = new Set();
let queueOnly = false;
let latestQueue = [];
let latestHistory = [];
let lifecycleBusy = false;
let lifecycleMessageJobId = null;
let pendingLifecycleJobId = null;
const summaryDialog = document.querySelector("#job-summary-dialog");
const summaryContent = document.querySelector("#job-summary-content");
let dashboardRepository = null;
let summarySelection = null;
let summarySignature = "";

function renderSummary() {
  const job = summarySelection?.repository === dashboardRepository
    ? observedJobs.get(summarySelection.jobId) : null;
  if (!job) {
    summarySignature = "";
    summaryContent.textContent = "This job's evidence is unavailable or the repository changed. Close and reopen the summary for the selected job.";
    return;
  }
  const sections = jobSummarySections(job, stageNames);
  const links = relatedJobLinks(job);
  const logs = (job.logs ?? []).slice(-200).map((entry) => summaryText(entry.message));
  const signature = JSON.stringify([sections, links, logs, job.droppedLogs]);
  if (signature === summarySignature) { return; }
  summarySignature = signature;
  const logsOpen = summaryContent.querySelector("details")?.open ?? false;
  const scrollTop = summaryDialog.scrollTop;
  summaryContent.replaceChildren();
  for (const section of sections) {
    const heading = document.createElement("h3");
    heading.textContent = section.heading;
    const list = document.createElement("ul");
    for (const line of section.lines) {
      const item = document.createElement("li");
      item.textContent = line;
      list.append(item);
    }
    summaryContent.append(heading, list);
  }
  const linkHeading = document.createElement("h3");
  linkHeading.textContent = "Related work items and pull requests";
  summaryContent.append(linkHeading);
  if (links.length) {
    const list = document.createElement("ul");
    for (const link of links) {
      const item = document.createElement("li");
      const anchor = document.createElement("a");
      anchor.href = link.url;
      anchor.textContent = link.label;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      item.append(anchor);
      list.append(item);
    }
    summaryContent.append(list);
  } else {
    const missing = document.createElement("p");
    missing.textContent = "No work-item or pull-request links were recorded.";
    summaryContent.append(missing);
  }
  const details = document.createElement("details");
  details.open = logsOpen;
  const label = document.createElement("summary");
  label.textContent = "Recorded logs";
  const note = document.createElement("p");
  note.textContent = logs.length
    ? "Up to the last 200 retained log entries; sensitive details and links are omitted. Run details contains the raw retained logs."
    : "No raw logs were retained for this job. Historical summaries do not retain raw logs.";
  const output = document.createElement("pre");
  output.textContent = logs.join("\n") || "No retained logs available.";
  details.append(label, note, output);
  summaryContent.append(details);
  summaryDialog.scrollTop = scrollTop;
}

function openJobSummary(jobId) {
  if (!observedJobs.has(jobId)) { return; }
  selectJob(jobId);
  summarySelection = { repository: dashboardRepository, jobId };
  summarySignature = "";
  renderSummary();
  summaryDialog.showModal();
}
summaryButton.addEventListener("click", () => {
  if (composingNewConversation) { return; }
  openJobSummary(selectedJobId);
});
function downloadJobDocument(kind) {
  const job = summarySelection?.repository === dashboardRepository
    ? observedJobs.get(summarySelection.jobId) : null;
  if (!job) { return; }
  const file = kind === "tests" ? createTestCaseWorkbook(job) : createJobWordDocument(job, stageNames, kind);
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = `fixlab-${kind}-${String(job.id).replace(/[^a-z0-9_-]/giu, "").slice(0, 100)}.${kind === "tests" ? "xlsx" : "docx"}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
document.querySelector("#job-report-download").addEventListener("click", () => downloadJobDocument("report"));
document.querySelector("#job-spec-download").addEventListener("click", () => downloadJobDocument("spec"));
document.querySelector("#job-tests-download").addEventListener("click", () => downloadJobDocument("tests"));
document.querySelector("#job-logs-open").addEventListener("click", () => {
  if (!summarySelection || summarySelection.repository !== dashboardRepository) { return; }
  selectJob(summarySelection.jobId);
  summaryDialog.close();
  openWorkspaceView("details-view");
  document.querySelector("#logs").scrollIntoView({ block: "nearest" });
});
document.querySelector("#job-summary-close").addEventListener("click", () => summaryDialog.close());
summaryDialog.addEventListener("close", () => {
  summarySelection = null;
  summarySignature = "";
  summaryContent.replaceChildren();
  summaryButton.focus();
});

function openWorkspaceView(viewId) {
  const chat = ["chat-view", "jobs-view", "details-view"].includes(viewId);
  document.body.classList.toggle("job-list-mode", viewId === "jobs-view");
  chatView.hidden = !chat;
  workspaceTools.hidden = chat;
  jobOverview.hidden = !chat;
  if (viewId === "details-view") {
    chatJobDetails.open = true;
  }
  for (const button of workspaceNavigation) {
    const selected = button.dataset.open === viewId &&
      (viewId !== "jobs-view" || Boolean(button.dataset.queueOnly) === queueOnly);
    if (selected) {
      button.setAttribute("aria-current", "page");
      document.querySelector("#workspace-tools-title").textContent = button.textContent;
    } else {
      button.removeAttribute("aria-current");
    }
    if (["connections-view", "settings-view"].includes(button.dataset.open)) {
      document.getElementById(button.dataset.open).hidden = button.dataset.open !== viewId;
    }
  }
  document.querySelector(".repository-sidebar").classList.remove("navigation-open");
  document.querySelector("#navigation-toggle").setAttribute("aria-expanded", "false");
}

for (const button of workspaceNavigation) {
  button.addEventListener("click", () => {
    queueOnly = button.dataset.queueOnly === "true";
    renderQueue(activeJob, latestQueue, latestHistory, heldJobs);
    openWorkspaceView(button.dataset.open);
  });
}
document.querySelector("#close-workspace-tools").addEventListener("click", () => openWorkspaceView("chat-view"));
document.querySelector("#navigation-toggle").addEventListener("click", (event) => {
  const expanded = document.querySelector(".repository-sidebar").classList.toggle("navigation-open");
  event.currentTarget.setAttribute("aria-expanded", String(expanded));
});
document.querySelector("#new-conversation").addEventListener("click", () => {
  composingNewConversation = true;
  jobInputPanel.hidden = true;
  formError.textContent = "";
  renderConversation(null);
  openWorkspaceView("chat-view");
  requestInput.focus();
});

function renderConversation(job) {
  chatJobDetails.hidden = !job;
  summaryButton.disabled = !job?.id || !observedJobs.has(job.id);
  screenshotsButton.disabled = summaryButton.disabled;
  renderLifecycle(job);
  const entries = [];
  if (job) {
    entries.push({ role: "You", message: job.request });
    for (const entry of (job.activity ?? []).slice(-40)) {
      entries.push({ role: "FixLab", message: entry.message });
    }
    if (!(job.activity?.length)) {
      for (const [stage, result] of Object.entries(job.stages ?? {})) {
        if (result.message && result.status !== "pending") {
          entries.push({ role: "FixLab", message: `${stage}: ${result.message}` });
        }
      }
    }
    if (job.error) {
      entries.push({ role: "FixLab", message: job.error });
    }
  }
  const signature = JSON.stringify([job?.id, job?.status, entries, job?.canResume, job?.canComment]);
  if (signature === conversationSignature) {
    return;
  }
  conversationSignature = signature;
  chatWelcome.hidden = Boolean(job);
  conversationState.hidden = !job;
  conversationState.classList.toggle("waiting", Boolean(job?.canResume));
  conversationTitle.textContent = !job
    ? "Ready when you are"
    : job.canResume
      ? "Your response is needed"
      : job.status === "running"
        ? "FixLab is working"
        : job.status === "passed"
          ? "Run completed"
          : `Run ${job.status}`;
  conversationDetail.textContent = !job
    ? ""
    : job.canResume
      ? "Review the message and use the response controls below to continue this job."
      : job.canComment
        ? "Progress appears here. You can add a comment to the current session below."
        : "Open Run details for stage results, browser evidence and logs.";
  chatThread.replaceChildren();
  for (const entry of entries) {
    const article = document.createElement("article");
    article.className = `chat-message ${entry.role === "You" ? "user-message" : "assistant-message"}`;
    const label = document.createElement("strong");
    label.textContent = entry.role;
    const message = document.createElement("p");
    message.textContent = entry.message;
    article.append(label, message);
    chatThread.append(article);
  }
}

function renderLifecycle(job) {
  if (lifecycleMessageJobId !== job?.id) {
    lifecycleMessage.textContent = "";
    lifecycleMessageJobId = job?.id;
    pendingLifecycleJobId = null;
  }
  if (!lifecycleBusy && pendingLifecycleJobId === job?.id &&
      !["holding", "stopping"].includes(job?.status)) {
    lifecycleMessage.textContent = "Job action completed. Recorded findings remain available.";
    pendingLifecycleJobId = null;
  }
  const active = Boolean(job && job.id === activeJob?.id);
  const held = heldJobs.some((item) => item.id === job?.id);
  const waiting = queuedJobIds.has(job?.id);
  const actionable = active && ["running", "blocked", "failed"].includes(job?.status);
  lifecyclePanel.hidden = !job || composingNewConversation;
  document.querySelector("#lifecycle-selection").textContent = job ? `Selected job: ${job.request.slice(0, 160)}` : "";
  for (const [button, available] of [
    [holdJobButton, actionable || waiting],
    [resumeHeldJobButton, held && job?.status === "held"],
    [stopJobButton, actionable || waiting || held],
    [restartJobButton, ["passed", "failed", "blocked", "cancelled"].includes(job?.status) && !held && !waiting]
  ]) {
    button.hidden = button === resumeHeldJobButton && !available;
    button.disabled = lifecycleBusy || !available;
  }
}

for (const [button, endpoint, confirmation] of [
  [holdJobButton, "/api/jobs/hold", "Hold this job? Its owned executor will stop before another job starts. Its session and available inputs will be kept for resuming."],
  [resumeHeldJobButton, "/api/jobs/resume", "Resume this held job in the same session, or add it to the waiting queue? Any uncertain requests must be reconciled before retrying."],
  [stopJobButton, "/api/job/stop", "End this job? Stop only its owned executor and keep the recorded outcome in history. This does not roll back requests already completed. Private inputs may need to be attached again for a new job."],
  [restartJobButton, "/api/jobs/restart", "Start a new job and session from this job's retained intake? The original outcome stays in history. Do not replay uncertain business updates without checking their result."]
]) {
  button.addEventListener("click", async () => {
    if (button.disabled || lifecycleBusy || composingNewConversation) { return; }
    const jobId = selectedJobId;
    const repository = dashboardRepository;
    if (!jobId || !window.confirm(confirmation)) { return; }
    lifecycleBusy = true;
    lifecycleMessage.textContent = "Applying the selected job action...";
    renderLifecycle(observedJobs.get(selectedJobId));
    try {
      const body = await fetchJson(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId })
      });
      if (repository !== dashboardRepository) { return; }
      activeJob = body.job;
      renderQueue(activeJob, body.queue, body.history, body.held);
      if (body.restartedJobId && selectedJobId === jobId && !composingNewConversation) {
        selectedJobId = body.restartedJobId;
      }
      renderJob(observedJobs.get(selectedJobId) ?? activeJob, activeJob);
      if (selectedJobId === jobId || selectedJobId === body.restartedJobId) {
        pendingLifecycleJobId = ["holding", "stopping"].includes(body.job?.status) ? jobId : null;
        lifecycleMessage.textContent = pendingLifecycleJobId
          ? "Stop requested. Waiting for the owned executor to exit before releasing the job."
          : "Job action applied. Recorded findings remain available.";
      }
    } catch (error) {
      if (repository === dashboardRepository && selectedJobId === jobId && !composingNewConversation) {
        lifecycleMessage.textContent = error.message;
      }
    } finally {
      lifecycleBusy = false;
      renderLifecycle(composingNewConversation ? null : observedJobs.get(selectedJobId));
    }
  });
}

screenshotsButton.addEventListener("click", () => {
  if (screenshotsButton.disabled || composingNewConversation) { return; }
  openWorkspaceView("details-view");
  playwrightEvidence.tabIndex = -1;
  playwrightEvidence.scrollIntoView({ block: "start" });
  playwrightEvidence.focus({ preventScroll: true });
  void refreshPlaywrightEvidence();
});

const form = document.querySelector("#job-form");
const startButton = document.querySelector("#start-button");
const formError = document.querySelector("#form-error");
const readinessElement = document.querySelector("#readiness");
const stagesElement = document.querySelector("#stages");
const jobStatusElement = document.querySelector("#job-status");
const jobUsageElement = document.querySelector("#job-usage");
const testingRunnerSelect = document.querySelector("#testing-runner");
const testFileInput = document.querySelector("#test-files");
const adoTestSource = document.querySelector("#ado-test-source");
const adoTestChildren = document.querySelector("#ado-test-children");
const adoTestLoad = document.querySelector("#ado-test-load");
const adoTestClear = document.querySelector("#ado-test-clear");
const adoTestMessage = document.querySelector("#ado-test-message");
const adoTestList = document.querySelector("#ado-test-cases");
let importedTestCases = [];
let importedTestReferences = [];
let selectedTestCaseIds = new Set();
let loadedTestSource = "";
let importingTestCases = false;
let submittingJob = false;
const testEvidenceElement = document.querySelector("#test-evidence");
const testEvidenceScenario = document.querySelector(
  "#test-evidence-scenario"
);
const testDataSource = document.querySelector("#test-data-source");
const testMutationMode = document.querySelector("#test-mutation-mode");
const queuePanel = document.querySelector("#queue-panel");
const queueCount = document.querySelector("#queue-count");
const queueList = document.querySelector("#queue-list");
const bugResultsPanel = document.querySelector("#bug-results-panel");
const bugResultsElement = document.querySelector("#bug-results");
const agentActivityPanel = document.querySelector("#agent-activity-panel");
const agentActivityElement = document.querySelector("#agent-activity");
const logsElement = document.querySelector("#logs");
const azureDevOpsIntake = document.querySelector("#azure-devops-intake");
const workItemInput = document.querySelector("#work-item");
const loadWorkItemButton = document.querySelector("#load-work-item");
const workItemSummary = document.querySelector("#work-item-summary");
const workItemCount = document.querySelector("#work-item-count");
const workItemList = document.querySelector("#work-item-list");
const requestInput = document.querySelector("#request");
const screenshotInput = document.querySelector("#screenshots");
const screenshotList = document.querySelector("#screenshot-list");
const screenshotMessage = document.querySelector("#screenshot-message");
const targetEnvironmentSelect = document.querySelector(
  "#target-environment"
);
const browserTargetSelect = document.querySelector("#browser-target");
let browserTargets = [];
const liveAccessForm = document.querySelector("#live-access-form");
const liveAccessEnvironments = document.querySelector("#live-access-environments");
const liveAccessSave = document.querySelector("#live-access-save");
const liveAccessMessage = document.querySelector("#live-access-message");
let liveAccessRevision = null;

function renderBrowserSettings(settings) {
  liveAccessRevision = settings.revision;
  liveAccessEnvironments.replaceChildren();
  for (const environment of ["dev", "sit", "uat"]) {
    const target = settings.targets.find((entry) => entry.environment.toLowerCase() === environment);
    const scope = settings.writeScopes[environment];
    const fieldset = document.createElement("fieldset");
    fieldset.dataset.environment = environment;
    fieldset.dataset.targetId = target?.id ?? "";
    fieldset.dataset.methods = JSON.stringify(scope?.methods ?? ["POST", "PUT", "PATCH"]);
    const legend = document.createElement("legend");
    legend.textContent = environment.toUpperCase();
    fieldset.append(legend);
    const appendControl = (caption, control, name) => {
      control.id = `live-${environment}-${name}`;
      control.dataset.field = name;
      const label = document.createElement("label");
      label.htmlFor = control.id;
      label.textContent = caption;
      fieldset.append(label, control);
    };
    const url = document.createElement("input");
    url.type = "url";
    url.maxLength = 2000;
    url.placeholder = "https://app.environment.example.test";
    url.value = target?.url ?? "";
    appendControl(`${environment.toUpperCase()} live UI address`, url, "url");
    const access = document.createElement("select");
    access.append(new Option("Read-only", "read-only"), new Option("Allow updates", "updates"));
    access.value = scope?.enabled ? "updates" : "read-only";
    appendControl(`${environment.toUpperCase()} test access`, access, "access");
    const bases = document.createElement("textarea");
    bases.rows = 3;
    bases.maxLength = 16000;
    bases.placeholder = "https://api.environment.example.test/v1/";
    bases.value = (scope?.baseUrls ?? []).join("\n");
    appendControl(`${environment.toUpperCase()} approved API bases (one per line)`, bases, "bases");
    const updateRequired = () => {
      url.required = access.value === "updates";
      bases.required = access.value === "updates";
    };
    access.addEventListener("change", updateRequired);
    updateRequired();
    const methods = document.createElement("p");
    methods.className = "guidance";
    methods.textContent = `Update methods: ${JSON.parse(fieldset.dataset.methods).join(", ")}. Requests outside these API bases remain blocked. Leave an unused environment blank.`;
    fieldset.append(methods);
    liveAccessEnvironments.append(fieldset);
  }
  liveAccessSave.disabled = false;
}

async function refreshBrowserSettings() {
  liveAccessSave.disabled = true;
  try {
    renderBrowserSettings(await fetchJson("/api/browser-settings"));
    liveAccessMessage.textContent = "Settings loaded. Changes apply only after saving.";
    liveAccessMessage.className = "guidance";
  } catch (error) {
    liveAccessMessage.textContent = error.message;
    liveAccessMessage.className = "error";
  }
}

liveAccessForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fieldsets = [...liveAccessEnvironments.querySelectorAll("fieldset")];
  const environments = fieldsets.map((fieldset) => ({
    environment: fieldset.dataset.environment,
    targetId: fieldset.dataset.targetId,
    url: fieldset.querySelector('[data-field="url"]').value.trim(),
    allowUpdates: fieldset.querySelector('[data-field="access"]').value === "updates",
    baseUrls: fieldset.querySelector('[data-field="bases"]').value.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean),
    methods: JSON.parse(fieldset.dataset.methods)
  }));
  liveAccessSave.disabled = true;
  fieldsets.forEach((fieldset) => { fieldset.disabled = true; });
  try {
    const settings = await fetchJson("/api/browser-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: liveAccessRevision, environments })
    });
    renderBrowserSettings(settings);
    liveAccessMessage.textContent = "Live-test settings saved for this repository. Future runs and retries use this access without another permission prompt.";
    liveAccessMessage.className = "guidance";
    await refresh();
  } catch (error) {
    liveAccessMessage.textContent = error.message;
    liveAccessMessage.className = "error";
  } finally {
    fieldsets.forEach((fieldset) => { fieldset.disabled = false; });
    liveAccessSave.disabled = false;
  }
});
document.querySelector("#live-access-reload").addEventListener("click", refreshBrowserSettings);

const liveConfigForm = document.querySelector("#live-config-form");
const liveConfigMode = document.querySelector("#live-config-mode");
const liveConfigMessage = document.querySelector("#live-config-message");
const liveDiscoveryMessage = document.querySelector("#live-config-discovery-message");
const liveConfigSave = document.querySelector("#live-config-save");
const liveConfigFields = {
  appDirectory: "#live-config-app-directory", appCommand: "#live-config-app-command",
  port: "#live-config-port", healthUrl: "#live-config-health",
  testDirectory: "#live-config-test-directory", testCommand: "#live-config-test-command",
  authRequired: "#live-config-auth-required", authCommand: "#live-config-auth-command",
  authPaths: "#live-config-auth-paths", proofCommand: "#live-config-proof", apiOrigins: "#live-config-origins"
};
const liveConfigDrafts = new Map();
let liveConfigRevision = null;
let liveConfigPreviousMode = "browser";
let liveSuggestions = { applications: [], runners: [] };

function liveConfigInput() {
  const values = Object.fromEntries(Object.entries(liveConfigFields).map(([name, selector]) =>
    [name, document.querySelector(selector).value.trim()]));
  return {
    ...values, mode: liveConfigMode.value,
    authRequired: values.authRequired === "" ? null : values.authRequired === "yes",
    authPaths: values.authPaths.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean),
    apiOrigins: values.apiOrigins.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean)
  };
}

function renderLiveConfigFields(configuration = {}) {
  for (const [name, selector] of Object.entries(liveConfigFields)) {
    let value = configuration[name] ?? "";
    if (name === "authRequired") { value = value === true ? "yes" : value === false ? "no" : ""; }
    if (Array.isArray(value)) { value = value.join("\n"); }
    document.querySelector(selector).value = String(value);
  }
  document.querySelector("#live-config-auth-fields").hidden =
    document.querySelector("#live-config-auth-required").value !== "yes";
  document.querySelector("#live-config-api-fields").hidden = liveConfigMode.value !== "api";
}

function renderLiveSuggestions() {
  for (const [selector, entries, placeholder] of [
    ["#live-config-app-suggestion", liveSuggestions.applications, "Select an application"],
    ["#live-config-runner-suggestion", liveSuggestions.runners, "Select a runner"]
  ]) {
    const select = document.querySelector(selector);
    select.replaceChildren(new Option(placeholder, ""), ...entries.map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.kind === liveConfigMode.value || entry.kind === "both")
      .map(({ entry, index }) => new Option(`${entry.directory} — ${entry.command} (${entry.source})`, String(index))));
  }
}

async function refreshLiveConfig() {
  liveConfigSave.disabled = true;
  try {
    const result = await fetchJson("/api/live-test-configuration");
    liveConfigRevision = result.revision;
    liveConfigMode.value = result.configuration.mode;
    liveConfigPreviousMode = result.configuration.mode;
    liveConfigDrafts.clear();
    renderLiveConfigFields(result.configuration);
    renderLiveSuggestions();
    liveConfigSave.disabled = false;
    liveConfigMessage.textContent = "Settings loaded. Changes are saved only when you choose Save.";
  } catch (error) { liveConfigMessage.textContent = error.message; }
}

document.querySelector("#live-config-reload").addEventListener("click", refreshLiveConfig);
document.querySelector("#live-config-auth-required").addEventListener("change", () => {
  document.querySelector("#live-config-auth-fields").hidden =
    document.querySelector("#live-config-auth-required").value !== "yes";
});
liveConfigMode.addEventListener("change", () => {
  const previous = liveConfigInput();
  previous.mode = liveConfigPreviousMode;
  liveConfigDrafts.set(liveConfigPreviousMode, previous);
  liveConfigPreviousMode = liveConfigMode.value;
  renderLiveConfigFields(liveConfigDrafts.get(liveConfigMode.value));
  renderLiveSuggestions();
});
document.querySelector("#live-config-discover").addEventListener("click", async () => {
  try {
    liveSuggestions = await fetchJson("/api/live-test-discovery");
    renderLiveSuggestions();
    liveDiscoveryMessage.textContent = `Found ${liveSuggestions.applications.length} applications and ${liveSuggestions.runners.length} runners. Review each choice.`;
  } catch (error) { liveDiscoveryMessage.textContent = error.message; }
});
document.querySelector("#live-config-apply").addEventListener("click", () => {
  const appIndex = document.querySelector("#live-config-app-suggestion").value;
  const runnerIndex = document.querySelector("#live-config-runner-suggestion").value;
  const app = appIndex === "" ? null : liveSuggestions.applications[Number(appIndex)];
  const runner = runnerIndex === "" ? null : liveSuggestions.runners[Number(runnerIndex)];
  if (!app && !runner) { liveDiscoveryMessage.textContent = "Select an application or runner first."; return; }
  for (const [name, value] of Object.entries({
    appDirectory: app?.directory, appCommand: app?.command, port: app?.port,
    healthUrl: app?.healthUrl, testDirectory: runner?.directory, testCommand: runner?.command
  })) {
    const field = document.querySelector(liveConfigFields[name]);
    if (!field.value && value !== undefined && value !== null) { field.value = String(value); }
  }
  liveDiscoveryMessage.textContent = "Suggestions filled empty fields only. Review all values and authentication.";
});
liveConfigForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  liveConfigSave.disabled = true;
  try {
    const result = await fetchJson("/api/live-test-configuration", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: liveConfigRevision, configuration: liveConfigInput() })
    });
    liveConfigRevision = result.revision;
    renderLiveConfigFields(result.configuration);
    liveConfigMessage.textContent = result.configuration.mode === "api"
      ? "API settings saved. API-only live execution remains unsupported and blocked."
      : "Live-test setup saved for this repository. No sign-in or tests were run.";
    await refresh();
  } catch (error) { liveConfigMessage.textContent = error.message; }
  finally { liveConfigSave.disabled = false; }
});

browserTargetSelect.addEventListener("change", () => {
  const target = browserTargets.find((entry) => entry.id === browserTargetSelect.value);
  if (target) {
    targetEnvironmentSelect.value = target.environment;
    document.querySelector('input[name="mode"][value="playwright-only"]').checked = true;
  }
  void refreshPlaywrightStatus();
});
const jobInputPanel = document.querySelector("#job-input-panel");
const jobInputTitle = document.querySelector("#job-input-title");
const jobInputCount = document.querySelector("#job-input-count");
const jobInputGuidance = document.querySelector("#job-input-guidance");
const jobInputAction = document.querySelector("#job-input-action");
const jobInputDetails = document.querySelector("#job-input-details");
const jobInputSubmit = document.querySelector("#job-input-submit");
const jobInputMessage = document.querySelector("#job-input-message");
const retryLiveTestButton = document.createElement("button");
retryLiveTestButton.id = "retry-live-test";
retryLiveTestButton.type = "button";
retryLiveTestButton.textContent = "Retry Playwright live test";
retryLiveTestButton.hidden = true;
const skipLiveTestButton = document.createElement("button");
skipLiveTestButton.id = "skip-live-test";
skipLiveTestButton.type = "button";
skipLiveTestButton.className = "secondary";
skipLiveTestButton.textContent = "Skip Playwright live test";
skipLiveTestButton.hidden = true;
const approvePullRequestButton = document.createElement("button");
approvePullRequestButton.id = "approve-pull-request";
approvePullRequestButton.type = "button";
approvePullRequestButton.textContent = "Approve and create PR";
approvePullRequestButton.hidden = true;
const dismissFailedJobButton = document.createElement("button");
dismissFailedJobButton.id = "dismiss-failed-job";
dismissFailedJobButton.type = "button";
dismissFailedJobButton.className = "secondary";
dismissFailedJobButton.textContent = "Dismiss failed job and continue queue";
dismissFailedJobButton.hidden = true;
jobInputSubmit.before(
  retryLiveTestButton,
  skipLiveTestButton,
  approvePullRequestButton,
  dismissFailedJobButton
);
const playwrightStatus = document.querySelector("#playwright-status");
const playwrightGuidance = document.querySelector("#playwright-guidance");
const playwrightCheck = document.querySelector("#playwright-check");
const playwrightConnect = document.querySelector("#playwright-connect");
const onboardingStatus = document.querySelector("#onboarding-status");
const onboardingOrganization = document.querySelector(
  "#onboarding-organization"
);
const onboardingProject = document.querySelector("#onboarding-project");
const onboardingSave = document.querySelector("#onboarding-save");
const onboardingMessage = document.querySelector("#onboarding-message");
const playwrightEvidence = document.createElement("div");
playwrightEvidence.className = "playwright-evidence";
playwrightEvidence.innerHTML = `
  <div class="section-heading">
    <h3 id="playwright-evidence-title">Selected job Playwright evidence</h3>
    <button id="playwright-evidence-refresh" type="button">Refresh evidence</button>
  </div>
  <p id="playwright-evidence-guidance" class="guidance">Select a job to view its browser evidence.</p>
  <div id="playwright-evidence-list" class="evidence-gallery"></div>
`;
stagesElement.after(playwrightEvidence);
const playwrightEvidenceRefresh = document.querySelector(
  "#playwright-evidence-refresh"
);
const playwrightEvidenceGuidance = document.querySelector(
  "#playwright-evidence-guidance"
);
const playwrightEvidenceTitle = document.querySelector(
  "#playwright-evidence-title"
);
const playwrightEvidenceList = document.querySelector(
  "#playwright-evidence-list"
);
const metricsPeriod = document.querySelector("#metrics-period");
const metricBugs = document.querySelector("#metric-bugs");
const metricCompleted = document.querySelector("#metric-completed");
const metricDuration = document.querySelector("#metric-duration");
const metricCacheReuse = document.querySelector("#metric-cache-reuse");
const metricStatuses = document.querySelector("#metric-statuses");
let loadedWorkItems = [];
let selectedScreenshots = [];
let activeJob = null;
let selectedJobId = null;
const observedJobs = new Map();
const expandedJobIds = new Set();
let renderedEvidenceJobId = null;

const maxScreenshots = 5;
const maxScreenshotBytes = 2 * 1024 * 1024;
const maxScreenshotTotalBytes = 8 * 1024 * 1024;
const allowedScreenshotTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp"
]);

function escapeText(value) {
  return String(value ?? "");
}

function formatDuration(milliseconds) {
  if (!Number.isFinite(milliseconds)) {
    return "—";
  }
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60) {
    return `${minutes}m ${remainingSeconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function renderReadiness(readiness) {
  document.querySelector("#workspace-repository").textContent = readiness.repository;
  const sidebarRepository = document.querySelector("#sidebar-repository");
  sidebarRepository.textContent = readiness.profileName || readiness.repository;
  sidebarRepository.title = readiness.repository;
  const ready = readiness.repositoryReady && readiness.profileReady;
  readinessElement.className = `readiness ${ready ? "ready" : "blocked"}`;
  readinessElement.textContent = ready
    ? `Ready: ${readiness.profileName || readiness.repository}`
    : `Not ready: ${readiness.error}`;
  startButton.disabled = !ready || submittingJob || importingTestCases;
  const selectedEnvironment = targetEnvironmentSelect.value;
  const environments = Array.isArray(readiness.environments)
    ? readiness.environments
    : [];
  targetEnvironmentSelect.replaceChildren(
    new Option("Profile default", ""),
    ...environments.map(
      (environment) =>
        new Option(environment.toUpperCase(), environment)
    )
  );
  if (
    environments.some(
      (environment) => environment === selectedEnvironment
    )
  ) {
    targetEnvironmentSelect.value = selectedEnvironment;
  }
  const selectedTarget = browserTargetSelect.value;
  browserTargets = readiness.browserTargets ?? [];
  browserTargetSelect.replaceChildren(
    new Option("Match supplied test URL (otherwise local)", ""),
    new Option("Local frontend", "local"),
    ...browserTargets.map((target) => new Option(
      `${target.environment.toUpperCase()} live site (${new URL(target.url).hostname}; ${target.writeMode === "approved-write" ? "updates allowed" : "read-only"})`, target.id
    ))
  );
  if (selectedTarget && selectedTarget !== "local" &&
      !browserTargets.some((target) => target.id === selectedTarget)) {
    const unavailable = new Option("Previously selected live site is no longer configured", selectedTarget);
    unavailable.disabled = true;
    browserTargetSelect.add(unavailable);
  }
  browserTargetSelect.value = selectedTarget;
}

function labelTestEvidence(value) {
  return String(value ?? "profile-defined")
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

async function refreshOnboarding() {
  try {
    const body = await fetchJson("/api/onboarding");
    onboardingOrganization.value = body.azureDevOps.organization;
    onboardingProject.value = body.azureDevOps.project;
    const configured =
      Boolean(body.azureDevOps.organization) &&
      Boolean(body.azureDevOps.project);
    onboardingStatus.className = `badge ${configured ? "passed" : "blocked"}`;
    onboardingStatus.textContent = configured ? "Configured" : "Required";
    onboardingMessage.textContent = configured
      ? "Numeric Azure DevOps bug IDs can be loaded."
      : "Enter the organization and project to enable numeric bug loading.";
  } catch (error) {
    onboardingStatus.className = "badge blocked";
    onboardingStatus.textContent = "Unavailable";
    onboardingMessage.textContent = error.message;
  }
}

function inferActiveStageFromLogs(logs = []) {
  const stagePatterns = [
    ["live-test", /\b(live[- ]test|browser validation|run(?:ning)? playwright)\b/i],
    ["local-stack", /\b(start(?:ing)? (?:the )?(?:local )?(?:stack|app|server)|local-stack)\b/i],
    ["review", /\b(self-review|code-review|review(?:ing)? (?:the )?(?:effective )?diff)\b/i],
    ["fix", /\b(edit|apply(?:ing)? patch|implement(?:ing)?|correct(?:ing)?|fix(?:ing)?)\b/i],
    ["reproduce", /\b(reproduc(?:e|ing)|focused test|run(?:ning)? tests?)\b/i],
    ["diagnosis", /\b(diagnos(?:e|ing|is)|root cause|trac(?:e|ing)|inspect(?:ing)? the affected)\b/i]
  ];
  for (const entry of [...logs].reverse()) {
    const message = String(entry?.message ?? "");
    const match = stagePatterns.find(([, pattern]) => pattern.test(message));
    if (match) {
      return match[0];
    }
  }
  return null;
}

function renderJob(job, currentActiveJob = job) {
  renderConversation(composingNewConversation ? null : job);
  const running = job?.status === "running";
  const isActive = Boolean(job?.id && job.id === currentActiveJob?.id);
  const activeNeedsQueue =
    currentActiveJob &&
    ["running", "blocked", "failed"].includes(currentActiveJob.status);
  startButton.disabled = readinessElement.classList.contains("blocked") || submittingJob || importingTestCases;
  startButton.textContent =
    activeNeedsQueue
      ? "Add to queue"
      : "Start job";
  const lastActivityAge =
    running && job?.lastActivityAt
      ? Date.now() - Date.parse(job.lastActivityAt)
      : null;
  jobStatusElement.textContent = job
    ? `${job.status} · ${job.requestType} · ${
        job.targetEnvironment || "profile default"
      } · ${formatDuration(job.durationMs)}${
        lastActivityAge === null
          ? ""
          : ` · last output ${formatDuration(lastActivityAge)} ago`
      }`
    : "Not started";
  jobStatusElement.className = `badge ${job?.status ?? ""}`;
  document.querySelector("#job-application-target").textContent = job
    ? `Application: ${job.browserTarget && job.browserTarget !== "local"
      ? `${job.browserTarget} (deployed site; not localhost)` : "Local frontend"}.`
    : "";
  jobUsageElement.textContent = !job
    ? ""
    : `${job.usage?.reported
      ? `Runtime-reported tokens: ${job.usage.inputTokens.toLocaleString()} input, ${job.usage.outputTokens.toLocaleString()} output; ${job.usage.cachedInputTokens.toLocaleString()} cached input.`
      : "Token usage unavailable until the runtime reports it; not zero."} Initial job prompt: ${job.promptBytes?.toLocaleString() ?? "unknown"} bytes (not a token estimate). Supplied test files: ${job.testingSummary?.fileCount ?? 0}.`;
  const testEvidence = job?.testEvidence;
  testEvidenceElement.hidden = !job;
  testEvidenceElement.classList.toggle(
    "reported",
    Boolean(testEvidence?.reported)
  );
  testEvidenceScenario.textContent =
    testEvidence?.scenario ||
    (testEvidence?.enabled === false
      ? "Browser automation is disabled. Repository test runner results appear in stage evidence."
      : "FixLab will reuse an equivalent test or generate only the missing focused Playwright coverage.");
  testDataSource.hidden = testEvidence?.enabled === false;
  testMutationMode.hidden = testEvidence?.enabled === false;
  testDataSource.textContent =
    `Data: ${labelTestEvidence(testEvidence?.source)}`;
  testMutationMode.textContent =
    `Mutations: ${labelTestEvidence(testEvidence?.mutationMode)}`;
  const bugIdentity =
    job?.bugs?.length === 1
      ? `Bug #${job.bugs[0].id}`
      : job?.request
        ? escapeText(job.request).slice(0, 80)
        : "Selected job";
  const evidenceKey = job ? `${job.id}:${job.browserAttempt ?? 0}` : null;
  if (renderedEvidenceJobId !== evidenceKey) {
    renderedEvidenceJobId = evidenceKey;
    evidenceRequest += 1;
    playwrightEvidenceTitle.textContent =
      `${bugIdentity} · Playwright evidence`;
    playwrightEvidenceGuidance.textContent = job?.id
      ? "Checking this job's safe Playwright screenshots and videos."
      : "Select a job to view its browser evidence.";
    playwrightEvidenceList.replaceChildren();
    void refreshPlaywrightEvidence();
  }

  const stageValues = stageNames.map(
    (name) => job?.stages?.[name] ?? { status: "pending", message: "" }
  );
  const inferredActiveStage =
    running &&
    !stageValues.some((stage) =>
      ["running", "blocked", "failed"].includes(stage.status)
    )
      ? inferActiveStageFromLogs(job?.logs) ??
        stageNames[
          stageValues.findIndex((stage) => stage.status === "pending")
        ]
      : null;
  stagesElement.replaceChildren();
  for (const name of stageNames) {
    const reportedStage =
      job?.stages?.[name] ?? { status: "pending", message: "" };
    const inferred = name === inferredActiveStage;
    const stage = inferred
      ? {
          status: "running",
          message:
            reportedStage.message ||
            "Agent is working in this step; waiting for its next stage update."
        }
      : reportedStage;
    const card = document.createElement("article");
    card.className = `stage ${stage.status}`;
    if (inferred) {
      card.classList.add("inferred");
    }
    const heading = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = name;
    const status = document.createElement("span");
    status.textContent = inferred ? "active now" : stage.status;
    heading.append(title, status);
    const message = document.createElement("p");
    message.textContent = escapeText(stage.message) || "Waiting";
    card.append(heading, message);
    stagesElement.append(card);
  }

  bugResultsElement.replaceChildren();
  const bugs = job?.bugs ?? [];
  bugResultsPanel.hidden = bugs.length === 0;
  for (const bug of bugs) {
    const row = document.createElement("tr");
    row.className = `bug-outcome ${bug.outcome}`;
    const identity = document.createElement("td");
    const identifier = bug.url
      ? document.createElement("a")
      : document.createElement("strong");
    if (bug.url) {
      identifier.href = bug.url;
      identifier.target = "_blank";
      identifier.rel = "noreferrer";
    }
    identifier.textContent = `#${bug.id}`;
    const title = document.createElement("span");
    title.textContent = bug.title;
    identity.append(identifier, title);
    const outcome = document.createElement("td");
    outcome.textContent = bug.outcome;
    const owner = document.createElement("td");
    owner.textContent = bug.owner || "Pending";
    const summary = document.createElement("td");
    summary.textContent = bug.summary || "Waiting for diagnosis";
    const pullRequest = document.createElement("td");
    const readiness = job.pullRequestReadiness ?? {
      status: "blocked",
      message: "Waiting for workflow evidence."
    };
    pullRequest.textContent = readiness.status;
    pullRequest.title = readiness.message;
    row.append(identity, outcome, owner, summary, pullRequest);
    bugResultsElement.append(row);
  }

  const activity = job?.activity ?? [];
  agentActivityPanel.hidden = activity.length === 0;
  agentActivityElement.replaceChildren();
  for (const entry of activity) {
    const item = document.createElement("li");
    const heading = document.createElement("div");
    const stage = document.createElement("strong");
    const timestamp = document.createElement("time");
    const message = document.createElement("p");
    stage.textContent = entry.stage;
    timestamp.dateTime = entry.timestamp;
    timestamp.textContent = new Date(entry.timestamp).toLocaleTimeString();
    message.textContent = entry.message;
    heading.append(stage, timestamp);
    item.append(heading, message);
    agentActivityElement.append(item);
  }

  const logLines = job?.logs?.map(
    (entry) => `[${entry.timestamp}] ${entry.stream}: ${entry.message}`
  );
  if (job?.droppedLogs > 0) {
    logLines.unshift(
      `[dashboard] ${job.droppedLogs} older log entries omitted from the bounded local view.`
    );
  }
  logsElement.textContent =
    logLines?.length > 0 ? logLines.join("\n") : "No job output yet.";
  logsElement.scrollTop = logsElement.scrollHeight;
  formError.textContent = composingNewConversation ? "" : job?.error ?? "";

  const canResume = isActive && Boolean(job?.canResume);
  const canComment = isActive && Boolean(job?.canComment);
  const canRetryLiveTest =
    canResume &&
    job?.status === "blocked" &&
    job?.stages?.["live-test"]?.status === "blocked" &&
    !job?.holdForManualLiveTest;
  const canApprovePullRequest =
    canResume &&
    job?.pullRequestReadiness?.status === "approval-required";
  const canDismissFailedJob =
    canResume && job?.status === "failed";
  jobInputPanel.hidden = composingNewConversation || !(canResume || canComment);
  document.querySelector("#branch-recovery-plan").hidden =
    !(canResume && job?.branchSyncIssue === "uncommitted");
  jobInputSubmit.disabled = !(canResume || canComment);
  retryLiveTestButton.hidden = !canRetryLiveTest;
  retryLiveTestButton.disabled = !canRetryLiveTest;
  skipLiveTestButton.hidden = !canRetryLiveTest;
  skipLiveTestButton.disabled = !canRetryLiveTest;
  approvePullRequestButton.hidden = !canApprovePullRequest;
  approvePullRequestButton.disabled = !canApprovePullRequest;
  dismissFailedJobButton.hidden = !canDismissFailedJob;
  dismissFailedJobButton.disabled = !canDismissFailedJob;
  jobInputCount.textContent = job
    ? `${job.inputCount} update(s) · ${job.pendingInputCount} pending`
    : "";
  if (canComment) {
    jobInputTitle.textContent = "Add comment to current job";
    jobInputGuidance.textContent =
      "The comment will be delivered to this same session automatically after its current agent turn finishes.";
    jobInputAction.value = "comment";
    jobInputAction.disabled = true;
    jobInputSubmit.textContent = "Queue comment";
  } else if (canResume) {
    jobInputAction.disabled = false;
    if (jobInputAction.value === "comment") {
      jobInputAction.value = "continue";
    }
    jobInputSubmit.textContent = "Resume FixLab";
    if (job.status === "blocked") {
      jobInputTitle.textContent = "Action needed";
      jobInputGuidance.textContent =
        canApprovePullRequest
          ? "All required validation gates passed. Explicit approval is required before FixLab creates or updates the pull request."
          : job?.holdForManualLiveTest &&
              job?.stages?.["live-test"]?.status === "blocked"
            ? `Automated Playwright is complete. Test the local application at ${job.manualLiveTestUrl || "the profile-defined URL"}, then select Continue and provide the manual result.`
          : job?.stages?.["live-test"]?.status === "blocked"
          ? "The browser gate could not finish. Retry reuses saved authentication and runs only Playwright; Skip records the missing browser evidence and continues under repository PR policy."
          : "Provide the missing authentication, safe data, approval, or manual result, then resume the same FixLab session.";
    } else if (job.status === "failed") {
      jobInputTitle.textContent = "Retry or correct this job";
      jobInputGuidance.textContent =
        "Review the failure above. To preserve and resume this job, choose Retry with the available prerequisite, enter the correction, then select Resume FixLab. If the job is obsolete, dismiss it as failed to start the next queued job without resuming or changing its repository work.";
    } else {
      jobInputTitle.textContent = "Add details or update the existing PR";
      jobInputGuidance.textContent =
        "Continue this completed session with one focused addition. FixLab reuses its evidence, branch, and pull request.";
    }
  }
}

function renderPlaywrightStatus(status) {
  playwrightStatus.className = `badge ${
    status.running ? "running" : status.ready ? "passed" : "blocked"
  }`;
  playwrightStatus.textContent = status.running
    ? status.ready
      ? "Connected · helper running"
      : "Authentication open"
    : status.ready
      ? "Connected"
      : status.configured
        ? "Not connected"
        : "Not configured";
  playwrightConnect.disabled = status.running || !status.configured;
  const pathSummary = status.paths
    .map((entry) => `${entry.ready ? "ready" : "missing"}: ${entry.path}`)
    .join(" · ");
  playwrightGuidance.textContent =
    status.error ||
    status.lastResult?.message ||
    pathSummary ||
    "Add browserAutomation.authentication to the repository profile.";
}

function browserSelectionQuery() {
  const id = browserTargetSelect.value ||
    (!composingNewConversation ? activeJob?.browserTarget : "") || "local";
  const target = browserTargets.find((entry) => entry.id === id);
  return `?${new URLSearchParams({
    browserTarget: id,
    targetEnvironment: targetEnvironmentSelect.value || target?.environment ||
      (!composingNewConversation ? activeJob?.targetEnvironment : "") || ""
  })}`;
}

async function refreshPlaywrightStatus() {
  try {
    renderPlaywrightStatus(await fetchJson(`/api/playwright/status${browserSelectionQuery()}`));
  } catch (error) {
    playwrightGuidance.textContent = error.message;
  }
}

let evidenceRequest = 0;
async function refreshPlaywrightEvidence() {
  const sequence = ++evidenceRequest;
  const jobId = composingNewConversation ? null : selectedJobId;
  const repository = dashboardRepository;
  const attempt = renderedEvidenceJobId;
  const current = () => sequence === evidenceRequest && repository === dashboardRepository &&
    jobId === (composingNewConversation ? null : selectedJobId) && attempt === renderedEvidenceJobId;
  playwrightEvidenceRefresh.disabled = true;
  try {
    if (!jobId) {
      playwrightEvidenceGuidance.textContent =
        "Select a job to view its browser evidence.";
      playwrightEvidenceList.replaceChildren();
      return;
    }
    const body = await fetchJson(
      `/api/playwright/artifacts?jobId=${encodeURIComponent(jobId)}`
    );
    if (!current()) { return; }
    playwrightEvidenceList.replaceChildren();
    playwrightEvidenceGuidance.textContent =
      body.artifacts.length > 0
        ? `${body.artifacts.length} evidence artifact(s) for this job`
        : "No safe screenshot or video exists for this job yet. This updates automatically while Playwright runs.";
    for (const artifact of body.artifacts) {
      const item = artifact.kind === "video"
        ? document.createElement("div")
        : document.createElement("a");
      if (artifact.kind === "video") {
        item.className = "evidence-item";
        const media = document.createElement("video");
        media.src = artifact.url;
        media.controls = true;
        media.preload = "metadata";
        media.setAttribute(
          "aria-label",
          `Playwright video evidence: ${artifact.name}`
        );
        item.append(media);
      } else {
        item.href = artifact.url;
        item.target = "_blank";
        item.rel = "noreferrer";
        const media = document.createElement("img");
        media.src = artifact.url;
        media.alt = `Playwright evidence: ${artifact.name}`;
        item.append(media);
      }
      const caption = document.createElement("span");
      caption.textContent = artifact.relativePath;
      item.append(caption);
      playwrightEvidenceList.append(item);
    }
  } catch (error) {
    if (current()) {
      playwrightEvidenceList.replaceChildren();
      playwrightEvidenceGuidance.textContent = error.message;
    }
  } finally {
    if (sequence === evidenceRequest) { playwrightEvidenceRefresh.disabled = false; }
  }
}

function queuedJobView(job) {
  return {
    ...job,
    status: job.status ?? "queued",
    startedAt: null,
    finishedAt: null,
    error: null,
    canResume: false,
    canComment: false,
    inputCount: 0,
    pendingInputCount: 0,
    durationMs: 0,
    usage: {},
    stages:
      job.stages ??
      Object.fromEntries(
        stageNames.map((stage) => [
          stage,
          { status: "pending", message: "" }
        ])
      ),
    bugs: job.bugs ?? [],
    logs: [],
    activity: [],
    droppedLogs: 0
  };
}

function rememberJob(job) {
  if (job?.id) {
    observedJobs.set(job.id, job);
  }
}

function selectJob(jobId) {
  composingNewConversation = false;
  selectedJobId = jobId;
  const selectedJob = observedJobs.get(jobId);
  if (selectedJob) {
    renderJob(selectedJob, activeJob);
  }
}

function renderQueue(currentJob, queue = [], history = [], held = heldJobs) {
  heldJobs = held;
  latestQueue = queue;
  latestHistory = history;
  queuedJobIds = new Set(queue.map((job) => job.id));
  const visibleIds = new Set([
    currentJob?.id,
    ...queue.map((job) => job.id),
    ...heldJobs.map((job) => job.id),
    ...history.map((job) => job.id)
  ]);
  for (const jobId of observedJobs.keys()) {
    if (!visibleIds.has(jobId)) {
      observedJobs.delete(jobId);
      expandedJobIds.delete(jobId);
    }
  }
  if (selectedJobId && !visibleIds.has(selectedJobId)) {
    selectedJobId = currentJob?.id ?? null;
  }
  rememberJob(currentJob);
  for (const job of history) {
    rememberJob(job);
  }
  for (const job of heldJobs) { rememberJob(job); }
  for (const job of queue) {
    observedJobs.set(job.id, queuedJobView({ ...observedJobs.get(job.id), ...job }));
  }
  const queuedIds = new Set(queue.map((job) => job.id));
  const recentJobs = [...observedJobs.values()]
    .filter(
      (job) =>
        job.id !== currentJob?.id &&
        !heldJobs.some((heldJob) => heldJob.id === job.id) &&
        !queuedIds.has(job.id)
    )
    .reverse();
  const entries = [
    ...(currentJob ? [{ job: currentJob, label: "Current" }] : []),
    ...queue.map((job) => ({
      job: observedJobs.get(job.id),
      label: `Waiting #${job.position}`
    })),
    ...(!queueOnly ? heldJobs.map((job) => ({ job, label: "Held" })) : []),
    ...(!queueOnly ? recentJobs.map((job) => ({ job, label: "Recent" })) : [])
  ];

  queuePanel.hidden = entries.length === 0;
  document.querySelector("#jobs-empty").hidden = entries.length > 0;
  document.querySelector("#jobs-empty").textContent = queueOnly
    ? "No current or queued jobs."
    : "No conversations yet. Start one from Chat.";
  document.querySelector("#job-queue-empty").hidden = !queueOnly || queue.length > 0;
  const nextSidebarSignature = JSON.stringify([
    composingNewConversation ? null : selectedJobId,
    entries.map(({ job }) => [job.id, job.request, job.status])
  ]);
  if (nextSidebarSignature !== sidebarSignature) {
    sidebarSignature = nextSidebarSignature;
    sidebarConversations.replaceChildren();
    for (const { job } of entries) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "recent-conversation";
      button.textContent = job.request;
      button.title = `${job.status} · ${job.request}`;
      if (!composingNewConversation && job.id === selectedJobId) {
        button.setAttribute("aria-current", "page");
      }
      button.addEventListener("click", () => {
        selectJob(job.id);
        openWorkspaceView("chat-view");
        renderQueue(currentJob, queue, history, heldJobs);
      });
      sidebarConversations.append(button);
    }
  }
  queuePanel.querySelector("h3").textContent = "Jobs";
  queueCount.textContent =
    queueOnly
      ? `${queue.length} waiting`
      : `${queue.length} waiting · ${heldJobs.length} held · ${recentJobs.length} recent`;
  queueList.replaceChildren();
  for (const { job, label } of entries) {
    const item = document.createElement("li");
    item.className = "job-row";
    if (expandedJobIds.has(job.id)) {
      item.classList.add("expanded");
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "job-selector";
    if ((selectedJobId ?? currentJob?.id) === job.id) {
      button.classList.add("selected");
    }
    const summary = document.createElement("strong");
    summary.textContent = `${label} · ${job.status} · ${job.requestType}`;
    const details = document.createElement("span");
    details.className = "job-request";
    details.textContent =
      ` · ${job.bugCount ?? job.bugs?.length ?? 0} bug(s) · ${job.request}`;
    button.append(summary, details);
    button.addEventListener("click", () => {
      selectJob(job.id);
      openWorkspaceView("chat-view");
      renderQueue(currentJob, queue, history, heldJobs);
    });
    item.append(button);
    const reportButton = document.createElement("button");
    reportButton.type = "button";
    reportButton.className = "secondary";
    reportButton.textContent = "View report";
    reportButton.setAttribute("aria-label", `View report for ${job.request}`);
    reportButton.addEventListener("click", () => openJobSummary(job.id));
    item.append(reportButton);
    if (job.request.length > 160) {
      const expandButton = document.createElement("button");
      const expanded = expandedJobIds.has(job.id);
      expandButton.type = "button";
      expandButton.className = "job-expand";
      expandButton.textContent = expanded ? "⌃" : "⌄";
      expandButton.setAttribute(
        "aria-label",
        `${expanded ? "Collapse" : "Expand"} bug text for ${label}`
      );
      expandButton.setAttribute("aria-expanded", String(expanded));
      expandButton.addEventListener("click", () => {
        const nextExpanded = !expandedJobIds.has(job.id);
        if (nextExpanded) {
          expandedJobIds.add(job.id);
        } else {
          expandedJobIds.delete(job.id);
        }
        item.classList.toggle("expanded", nextExpanded);
        expandButton.textContent = nextExpanded ? "⌃" : "⌄";
        expandButton.setAttribute("aria-expanded", String(nextExpanded));
        expandButton.setAttribute(
          "aria-label",
          `${nextExpanded ? "Collapse" : "Expand"} bug text for ${label}`
        );
      });
      item.append(expandButton);
    }
    queueList.append(item);
  }
  if (summaryDialog.open) { renderSummary(); }
}

function renderMetrics(metrics, warning) {
  metricBugs.textContent = metrics.bugs.toLocaleString();
  metricCompleted.textContent =
    `${metrics.completed.toLocaleString()} / ${metrics.queued.toLocaleString()} jobs`;
  metricDuration.textContent = formatDuration(metrics.averageDurationMs);
  metricCacheReuse.textContent =
    metrics.cacheReusePercent === null
      ? "—"
      : `${metrics.cacheReusePercent.toFixed(1)}%`;
  metricStatuses.textContent =
    warning ||
    `${metrics.passed} passed · ${metrics.failed} failed · ${metrics.blocked} blocked · exact usage available for ${metrics.usageJobs} completed job(s)`;
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error || `Request failed (${response.status})`);
  }
  return body;
}

function selectedIntakeSource() {
  return form.elements.intakeSource.value;
}

function renderWorkItems(workItems) {
  workItemList.replaceChildren();
  workItemCount.textContent = `${workItems.length} bug${workItems.length === 1 ? "" : "s"} loaded`;
  for (const workItem of workItems) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = workItem.webUrl;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = `#${workItem.id}`;
    item.append(
      link,
      ` · ${workItem.state || "Unknown"} · ${workItem.title} · ${workItem.commentCount || 0} comment(s) · ${workItem.imageCount || 0} image(s)${workItem.commentsWarning ? " · comments unavailable" : ""}${workItem.imagesWarning ? " · some images unavailable" : ""}`
    );
    workItemList.append(item);
  }
  workItemSummary.hidden = false;
}

function workItemsRequest(workItems) {
  const separator = "\n\n==============================\n\n";
  const blockBudget = Math.floor(
    (9800 - separator.length * (workItems.length - 1)) / workItems.length
  );
  return workItems
    .map((workItem) => {
      const header = [
        `Azure DevOps Bug ${workItem.id}: ${workItem.title}`,
        `URL: ${workItem.webUrl}`,
        workItem.state ? `State: ${workItem.state}` : ""
      ]
        .filter(Boolean)
        .join("\n");
      const evidence = [
        workItem.description,
        workItem.reproduction,
        workItem.acceptanceCriteria,
        workItem.commentsWarning,
        workItem.imagesWarning,
        ...(workItem.comments ?? []).map(
          (comment) =>
            `Comment by ${comment.author || "Unknown"}${comment.createdAt ? ` at ${comment.createdAt}` : ""}:\n${comment.text}`
        )
      ]
        .filter(Boolean)
        .join("\n\n");
      const evidenceBudget = Math.max(
        0,
        blockBudget - header.length - "\nEvidence:\n".length
      );
      return evidenceBudget > 0 && evidence
        ? `${header}\nEvidence:\n${evidence.slice(0, evidenceBudget)}`
        : header.slice(0, blockBudget);
    })
    .join(separator);
}

function workItemInputs(value) {
  return [
    ...new Set(
      String(value)
        .split(/[\s,]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  ];
}

function testSourceKey() {
  return JSON.stringify([adoTestSource.value.trim(), adoTestChildren.checked]);
}

function clearAdoTestCases() {
  importedTestCases = [];
  importedTestReferences = [];
  selectedTestCaseIds = new Set();
  loadedTestSource = "";
  adoTestList.replaceChildren();
  adoTestMessage.textContent = "";
  adoTestMessage.className = "guidance";
}

async function readAdoTestCases() {
  if (importingTestCases) {
    throw new Error("Wait for the current ADO test-case import to finish.");
  }
  const source = adoTestSource.value.trim();
  if (!source) {
    throw new Error("Enter an ADO test-case ID or test-suite link.");
  }
  clearAdoTestCases();
  importingTestCases = true;
  adoTestLoad.disabled = true;
  adoTestClear.disabled = true;
  adoTestSource.disabled = true;
  adoTestChildren.disabled = true;
  startButton.disabled = true;
  adoTestMessage.textContent = "Reading test specifications using your existing ADO sign-in…";
  try {
    const body = await fetchJson("/api/azure-devops/test-cases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, includeChildSuites: adoTestChildren.checked })
    });
    importedTestCases = body.cases;
    importedTestReferences = body.references ?? [];
    selectedTestCaseIds = new Set(importedTestCases.map((item) => item.id));
    loadedTestSource = testSourceKey();
    const updateSummary = () => {
      adoTestMessage.textContent =
        `${importedTestCases.length} case(s) read; ${selectedTestCaseIds.size} selected for the testing stage. No tests executed. ${(body.warnings ?? []).join(" ")}`;
    };
    for (const item of importedTestCases) {
      const row = document.createElement("li");
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = true;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          selectedTestCaseIds.add(item.id);
        } else {
          selectedTestCaseIds.delete(item.id);
        }
        updateSummary();
      });
      label.append(checkbox, ` #${item.id} ${item.title}`);
      row.append(label);
      adoTestList.append(row);
    }
    updateSummary();
  } catch (error) {
    clearAdoTestCases();
    adoTestMessage.textContent = error.message;
    adoTestMessage.className = "error";
    throw error;
  } finally {
    importingTestCases = false;
    adoTestLoad.disabled = false;
    adoTestClear.disabled = false;
    adoTestSource.disabled = false;
    adoTestChildren.disabled = false;
    startButton.disabled = readinessElement.classList.contains("blocked") || submittingJob;
  }
}

adoTestLoad.addEventListener("click", async () => {
  formError.textContent = "";
  try {
    await readAdoTestCases();
  } catch (error) {
    formError.textContent = error.message;
  }
});
adoTestClear.addEventListener("click", () => {
  adoTestSource.value = "";
  clearAdoTestCases();
});
adoTestSource.addEventListener("input", clearAdoTestCases);
adoTestChildren.addEventListener("change", clearAdoTestCases);

function validateSelectedScreenshots() {
  const files = selectedScreenshots;
  if (files.length > maxScreenshots) {
    throw new Error(`Select at most ${maxScreenshots} screenshots.`);
  }
  let total = 0;
  for (const file of files) {
    if (!allowedScreenshotTypes.has(file.type)) {
      throw new Error(`${file.name} is not a PNG, JPEG, or WebP image.`);
    }
    if (file.size > maxScreenshotBytes) {
      throw new Error(`${file.name} exceeds the 2 MiB per-file limit.`);
    }
    total += file.size;
  }
  if (total > maxScreenshotTotalBytes) {
    throw new Error("Selected screenshots exceed the 8 MiB total limit.");
  }
  return files;
}

function renderScreenshots() {
  screenshotList.replaceChildren();
  for (const file of selectedScreenshots) {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = `${file.name} (${Math.ceil(file.size / 1024)} KiB)`;
    item.append(label);
    screenshotList.append(item);
  }
}

function addScreenshots(files) {
  const next = [...selectedScreenshots, ...files];
  selectedScreenshots = next;
  try {
    validateSelectedScreenshots();
  } catch (error) {
    selectedScreenshots = next.slice(0, -files.length);
    throw error;
  }
  renderScreenshots();
}

function showScreenshotResult(message, error = false) {
  screenshotMessage.textContent = message;
  screenshotMessage.className = error ? "error" : "guidance";
}

function normalizeClipboardScreenshot(file, index) {
  if (file.name) {
    return file;
  }
  const extension = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp"
  }[file.type];
  return new File(
    [file],
    `pasted-${Date.now()}-${index + 1}${extension}`,
    {
      type: file.type,
      lastModified: file.lastModified
    }
  );
}

async function convertClipboardScreenshot(file, index) {
  if (allowedScreenshotTypes.has(file.type)) {
    return normalizeClipboardScreenshot(file, index);
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/png")
    );
    if (!blob) {
      throw new Error("The clipboard image could not be converted to PNG.");
    }
    return new File([blob], `pasted-${Date.now()}-${index + 1}.png`, {
      type: "image/png",
      lastModified: Date.now()
    });
  } finally {
    bitmap.close();
  }
}

function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("error", () =>
      reject(new Error(`Could not read ${file.name}.`))
    );
    reader.addEventListener("load", () => {
      const result = String(reader.result);
      const separator = result.indexOf(",");
      if (separator < 0) {
        reject(new Error(`Could not encode ${file.name}.`));
        return;
      }
      resolve({
        name: file.name,
        mimeType: file.type,
        base64: result.slice(separator + 1)
      });
    });
    reader.readAsDataURL(file);
  });
}

function loadedScreenshotFile(screenshot) {
  const binary = atob(screenshot.base64);
  const bytes = Uint8Array.from(
    binary,
    (character) => character.charCodeAt(0)
  );
  return new File([bytes], screenshot.name, {
    type: screenshot.mimeType,
    lastModified: Date.now()
  });
}

document.querySelectorAll("input[name='intakeSource']").forEach((input) => {
  input.addEventListener("change", () => {
    azureDevOpsIntake.hidden = selectedIntakeSource() !== "azure-devops";
  });
});

loadWorkItemButton.addEventListener("click", async () => {
  formError.textContent = "";
  loadWorkItemButton.disabled = true;
  try {
    const inputs = workItemInputs(workItemInput.value);
    if (inputs.length < 1 || inputs.length > 20) {
      throw new Error("Enter between 1 and 20 unique Azure DevOps IDs or URLs.");
    }
    const body = await fetchJson("/api/azure-devops/load", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workItems: inputs })
    });
    const loadedScreenshots = body.workItems.flatMap(
      (workItem) => workItem.screenshots ?? []
    );
    loadedWorkItems = body.workItems.map(
      ({ screenshots = [], ...workItem }) => ({
        ...workItem,
        imageCount: screenshots.length
      })
    );
    addScreenshots(loadedScreenshots.map(loadedScreenshotFile));
    renderWorkItems(loadedWorkItems);
    requestInput.value = workItemsRequest(loadedWorkItems);
  } catch (error) {
    loadedWorkItems = [];
    workItemSummary.hidden = true;
    formError.textContent = error.message;
  } finally {
    loadWorkItemButton.disabled = false;
  }
});

screenshotInput.addEventListener("change", () => {
  formError.textContent = "";
  try {
    const files = [...screenshotInput.files];
    addScreenshots(files);
    showScreenshotResult(
      `${files.length} screenshot(s) attached. ${selectedScreenshots.length} of ${maxScreenshots} selected.`
    );
  } catch (error) {
    formError.textContent = error.message;
    showScreenshotResult(error.message, true);
  } finally {
    screenshotInput.value = "";
  }
});

document.addEventListener("paste", async (event) => {
  const fileItems = [...(event.clipboardData?.items ?? [])].filter(
    (item) => item.kind === "file"
  );
  const items = fileItems.filter(
    (item) => item.kind === "file" && item.type.startsWith("image/")
  );
  if (items.length === 0) {
    if (fileItems.length > 0) {
      showScreenshotResult(
        "The pasted file is not recognized as an image. Paste a PNG, JPEG, or WebP screenshot.",
        true
      );
    }
    return;
  }
  event.preventDefault();
  formError.textContent = "";
  try {
    const files = items
    .map((item) => item.getAsFile())
      .filter(Boolean);
    addScreenshots(
      await Promise.all(files.map(convertClipboardScreenshot))
    );
    showScreenshotResult(
      `${files.length} pasted screenshot(s) attached. ${selectedScreenshots.length} of ${maxScreenshots} selected.`
    );
  } catch (error) {
    const message =
      error.message || "The clipboard image could not be added.";
    formError.textContent = message;
    showScreenshotResult(message, true);
  }
});

async function refresh() {
  try {
    const body = await fetchJson("/api/status");
    if (dashboardRepository && dashboardRepository !== body.readiness.repository) {
      observedJobs.clear();
      heldJobs = [];
      selectedJobId = null;
    }
    dashboardRepository = body.readiness.repository;
    activeJob = body.job;
    rememberJob(activeJob);
    for (const queuedJob of body.queue) {
      const existing = observedJobs.get(queuedJob.id);
      observedJobs.set(
        queuedJob.id,
        queuedJobView(existing ? { ...existing, ...queuedJob } : queuedJob)
      );
    }
    for (const historicalJob of body.history ?? []) {
      rememberJob(historicalJob);
    }
    if (!selectedJobId || !observedJobs.has(selectedJobId)) {
      selectedJobId = activeJob?.id ?? null;
    }
    renderReadiness(body.readiness);
    document.querySelector("#live-validation-policy").hidden = !body.skipLiveTest;
    const runnerValue = testingRunnerSelect.value;
    const runnerOptions = (body.readiness.testRunners ?? []).filter((runner) => !body.skipLiveTest || runner.framework !== "playwright");
    if (JSON.stringify(runnerOptions) !== testingRunnerSelect.dataset.runners) {
      testingRunnerSelect.replaceChildren(new Option("Select from relevant repository tests", ""));
      for (const runner of runnerOptions) {
        testingRunnerSelect.add(new Option(`${runner.id} (${runner.framework})`, runner.id));
      }
      testingRunnerSelect.value = runnerValue;
      testingRunnerSelect.dataset.runners = JSON.stringify(runnerOptions);
    }
    renderQueue(activeJob, body.queue, body.history, body.held);
    renderJob(observedJobs.get(selectedJobId) ?? activeJob, activeJob);
  } catch (error) {
    formError.textContent = error.message;
  }
}

async function refreshMetrics() {
  try {
    const body = await fetchJson(
      `/api/metrics?period=${encodeURIComponent(metricsPeriod.value)}`
    );
    renderMetrics(body.metrics, body.warning);
  } catch (error) {
    formError.textContent = error.message;
  }
}

metricsPeriod.addEventListener("change", refreshMetrics);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submittingJob || importingTestCases) {
    return;
  }
  submittingJob = true;
  formError.textContent = "";
  startButton.disabled = true;
  try {
    const data = new FormData(form);
    const intakeSource = data.get("intakeSource");
    if (intakeSource === "azure-devops" && loadedWorkItems.length === 0) {
      throw new Error("Load one or more Azure DevOps bugs before starting.");
    }
    if (adoTestSource.value.trim() && loadedTestSource !== testSourceKey()) {
      await readAdoTestCases();
    }
    const selectedCases = importedTestCases.filter((item) => selectedTestCaseIds.has(item.id));
    if (adoTestSource.value.trim() && !selectedCases.length) {
      throw new Error("Select at least one ADO test case or clear the optional ADO test source.");
    }
    const screenshots = await Promise.all(
      validateSelectedScreenshots().map(fileBase64)
    );
    const paths = String(data.get("testPaths") ?? "").split(/\r?\n/u).map((path) => path.trim()).filter(Boolean);
    const uploads = [...testFileInput.files];
    if (paths.length + uploads.length + (selectedCases.length ? 1 : 0) > 5) {
      throw new Error("Select at most five test files and repository references combined, including imported ADO cases.");
    }
    const files = await Promise.all(uploads.map(async (file) => {
      if (file.size > 64 * 1024) {
        throw new Error("Each test file must be at most 64 KiB.");
      }
      return {
        name: file.name,
        content: new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())
      };
    }));
    if (selectedCases.length) {
      files.push(buildAdoTestFile(selectedCases, importedTestReferences));
    }
    const body = await fetchJson("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: data.get("request"),
        requestType: data.get("requestType"),
        mode: data.get("mode"),
        pullRequestStrategy: data.get("separatePullRequests") === "on"
          ? "per-bug"
          : "common",
        runAllUiScenarios: data.get("runAllUiScenarios") === "on",
        targetEnvironment: data.get("targetEnvironment"),
        baseBranch: data.get("baseBranch") || "",
        browserTarget: data.get("browserTarget"),
        recordPlaywrightVideo:
          data.get("recordPlaywrightVideo") === "on",
        holdForManualLiveTest:
          data.get("holdForManualLiveTest") === "on",
        intakeSource,
        workItems: intakeSource === "azure-devops" ? loadedWorkItems : [],
        testing: {
          review: data.get("reviewInstructions"),
          instructions: data.get("testingInstructions"),
          runnerId: data.get("testingRunner"),
          files: [...paths.map((path) => ({ path })), ...files]
        },
        screenshots
      })
    });
    requestInput.value = "";
    for (const name of ["reviewInstructions", "testingInstructions", "testPaths"]) {
      form.elements.namedItem(name).value = "";
    }
    testFileInput.value = "";
    adoTestSource.value = "";
    clearAdoTestCases();
    requestInput.focus();
    selectedScreenshots = [];
    renderScreenshots();
    showScreenshotResult("");
    composingNewConversation = false;
    activeJob = body.job;
    selectedJobId = body.job?.id ?? null;
    rememberJob(body.job);
    renderJob(body.job, activeJob);
    renderQueue(activeJob, body.queue, body.history);
    openWorkspaceView("chat-view");
    await refreshMetrics();
  } catch (error) {
    formError.textContent = error.message;
  } finally {
    submittingJob = false;
    startButton.disabled = readinessElement.classList.contains("blocked");
  }
});

jobInputSubmit.addEventListener("click", async () => {
  jobInputMessage.textContent = "";
  formError.textContent = "";
  jobInputSubmit.disabled = true;
  try {
    const details = jobInputDetails.value.trim();
    if (!details) {
      throw new Error("Enter the additional details or manual result.");
    }
    const body = await fetchJson("/api/job/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: jobInputAction.value,
        details,
        ...(["retry", "continue"].includes(jobInputAction.value) &&
          browserTargetSelect.value && (browserTargetSelect.value !== activeJob?.browserTarget ||
            (targetEnvironmentSelect.value && targetEnvironmentSelect.value !== activeJob?.targetEnvironment)) ? {
            browserTarget: browserTargetSelect.value,
            targetEnvironment: targetEnvironmentSelect.value
          } : {})
      })
    });
    jobInputDetails.value = "";
    jobInputMessage.textContent =
      body.queued
        ? "Comment queued for the current session."
        : "Input accepted. FixLab resumed the same session.";
    if (!body.queued && body.job) {
      activeJob = body.job;
      rememberJob(body.job);
      targetEnvironmentSelect.value = body.job.targetEnvironment ?? "";
      browserTargetSelect.value = body.job.browserTarget ?? "local";
    }
    renderJob(body.job);
  } catch (error) {
    formError.textContent = error.message;
    jobInputSubmit.disabled = false;
  }
});

document.querySelector("#branch-recovery-use").addEventListener("click", () => {
  const choice = document.querySelector("#branch-recovery-choice").value;
  const plans = {
    "stash-plan": "Show me the uncommitted files and a precise stash, rebase, and restore plan for approval. Do not stash or change anything until I explicitly approve the plan.",
    manual: "I will commit or stash the uncommitted changes myself. Do not modify or stash them; wait for me to confirm before retrying.",
    retry: "I have handled the uncommitted changes. Verify the working folder and retry rebasing onto the selected base."
  };
  if (!plans[choice]) {
    jobInputMessage.textContent = "Select a plan first.";
    return;
  }
  jobInputDetails.value = plans[choice];
  jobInputAction.value = "continue";
  jobInputMessage.textContent = "Review the plan below, then select Resume FixLab.";
});

dismissFailedJobButton.addEventListener("click", async () => {
  jobInputMessage.textContent = "";
  formError.textContent = "";
  if (
    !window.confirm(
      "Dismiss this failed job? It will remain failed in dashboard history, its session will not resume, and the next queued job will start."
    )
  ) {
    return;
  }
  dismissFailedJobButton.disabled = true;
  try {
    const body = await fetchJson("/api/job/dismiss", {
      method: "POST"
    });
    jobInputMessage.textContent = body.job
      ? "Failed job dismissed. The next queued job has started."
      : "Failed job dismissed. The queue is empty.";
    if (body.dismissedJob) {
      rememberJob(body.dismissedJob);
    }
    activeJob = body.job;
    selectedJobId = body.job?.id ?? body.dismissedJob?.id ?? null;
    if (body.job) {
      rememberJob(body.job);
    }
    renderJob(body.job, activeJob);
    renderQueue(activeJob, body.queue, body.history);
    await refreshMetrics();
  } catch (error) {
    formError.textContent = error.message;
    dismissFailedJobButton.disabled = false;
  }
});

retryLiveTestButton.addEventListener("click", async () => {
  jobInputMessage.textContent = "";
  formError.textContent = "";
  retryLiveTestButton.disabled = true;
  try {
    const body = await fetchJson("/api/job/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "retry",
        ...(browserTargetSelect.value ? {
          browserTarget: browserTargetSelect.value,
          targetEnvironment: targetEnvironmentSelect.value
        } : {}),
        details:
          "Reuse completed work that is valid for the selected application target. Rerun only required browser prerequisites and the focused Playwright live-test gate using the profile-defined browser and test command, save at least one non-sensitive screenshot under the profile-defined working directory's test-results folder, and report the exact result. Keep the browser open for the authentication helper's full bounded sign-in window; do not repeat an unchanged authentication failure. Do not skip the required browser gate or claim blocked authentication passed. Browser-only jobs must not perform implementation or PR work."
      })
    });
    jobInputMessage.textContent =
      "Playwright retry started in the same FixLab session.";
    activeJob = body.job;
    selectedJobId = body.job?.id ?? selectedJobId;
    rememberJob(body.job);
    renderJob(body.job, activeJob);
  } catch (error) {
    formError.textContent = error.message;
    retryLiveTestButton.disabled = false;
  }
});

skipLiveTestButton.addEventListener("click", async () => {
  jobInputMessage.textContent = "";
  formError.textContent = "";
  skipLiveTestButton.disabled = true;
  try {
    const body = await fetchJson("/api/job/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "skip",
        details:
          "The user explicitly chose to skip only the blocked authenticated Playwright live-test gate. Mark live-test skipped, preserve the exact unverified browser risk and missing screenshot evidence, do not report it as passed, and continue the safe pull-request outcome according to repository policy without repeating completed work."
      })
    });

    jobInputMessage.textContent =
      "Playwright live test skipped with risk preserved.";
    activeJob = body.job;
    selectedJobId = body.job?.id ?? selectedJobId;
    rememberJob(body.job);
    renderJob(body.job, activeJob);
  } catch (error) {
    formError.textContent = error.message;
    skipLiveTestButton.disabled = false;
  }
});

approvePullRequestButton.addEventListener("click", async () => {
  jobInputMessage.textContent = "";
  formError.textContent = "";
  approvePullRequestButton.disabled = true;
  try {
    const body = await fetchJson("/api/job/input", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "continue",
        details:
          "I explicitly approve creating or updating the pull request for the validated fixes in this FixLab job. Reuse the existing configured user-owned branch and all completed evidence. Do not repeat diagnosis, builds, or Playwright unless a new change requires validation. Create no deployment."
      })
    });
    jobInputMessage.textContent =
      "Pull-request approval accepted. FixLab is creating or updating the PR.";
    activeJob = body.job;
    selectedJobId = body.job?.id ?? selectedJobId;
    rememberJob(body.job);
    renderJob(body.job, activeJob);
  } catch (error) {
    formError.textContent = error.message;
    approvePullRequestButton.disabled = false;
  }
});

playwrightCheck.addEventListener("click", refreshPlaywrightStatus);
playwrightEvidenceRefresh.addEventListener(
  "click",
  refreshPlaywrightEvidence
);

playwrightConnect.addEventListener("click", async () => {
  formError.textContent = "";
  playwrightConnect.disabled = true;
  try {
    renderPlaywrightStatus(
      await fetchJson(`/api/playwright/connect${browserSelectionQuery()}`, { method: "POST" })
    );
  } catch (error) {
    formError.textContent = error.message;
    await refreshPlaywrightStatus();
  }
});

onboardingSave.addEventListener("click", async () => {
  onboardingSave.disabled = true;
  onboardingMessage.textContent = "";
  try {
    const body = await fetchJson("/api/onboarding/azure-devops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        organization: onboardingOrganization.value,
        project: onboardingProject.value
      })
    });
    onboardingOrganization.value = body.azureDevOps.organization;
    onboardingProject.value = body.azureDevOps.project;
    onboardingStatus.className = "badge passed";
    onboardingStatus.textContent = "Configured";
    onboardingMessage.textContent =
      "Onboarding settings saved. Numeric bug loading is ready.";
  } catch (error) {
    onboardingStatus.className = "badge blocked";
    onboardingStatus.textContent = "Save failed";
    onboardingMessage.textContent = error.message;
  } finally {
    onboardingSave.disabled = false;
  }
});

refresh();
refreshMetrics();
refreshPlaywrightStatus();
refreshPlaywrightEvidence();
refreshOnboarding();
refreshBrowserSettings();
refreshLiveConfig();
setInterval(refresh, 1000);
setInterval(refreshMetrics, 5000);
setInterval(refreshPlaywrightStatus, 5000);
setInterval(refreshPlaywrightEvidence, 10000);
