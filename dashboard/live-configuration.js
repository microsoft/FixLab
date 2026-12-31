import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { containsCredential } from "../security/credential-policy.js";

// Non-secret startup switches with literal values; every other NAME=value stays rejected.
const harmlessAssignment = /(?<![\w-])(?:\$env:)?(?:PORT\s*=\s*(["']?)\d{1,5}\1|(?:BROWSER|CI|HOST|HTTPS|NODE_ENV)\s*=\s*(["']?)(?:none|true|false|localhost|127\.0\.0\.1|development|test)\2)(?=[\s;&"']|$)/giu;

function safeCommand(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 1000 ||
      containsCredential(value) ||
      /[\r\n\u0000]|https?:\/\/|-----BEGIN |Bearer\s+|\b[A-Za-z_][A-Za-z0-9_]*\s*=/iu.test(value.replace(harmlessAssignment, ""))) {
    throw new Error(`${label} must be a nonempty command without credentials, URLs, or environment assignments (except simple PORT, BROWSER, CI, HOST, HTTPS or NODE_ENV values)`);
  }
  return value.trim();
}

function safePath(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 500 ||
      isAbsolute(value) || /^(?:[A-Za-z]:|[/\\])|(?:^|[/\\])\.\.(?:[/\\]|$)|[\r\n\u0000]/u.test(value)) {
    throw new Error(`${label} must be a repository-relative path without parent traversal`);
  }
  return value.trim();
}

function localUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Health URL must be a valid loopback URL"); }
  if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("Health URL must be a credential-free loopback URL without query or fragment");
  }
  return url.href;
}

function approvedOrigins(value) {
  if (!Array.isArray(value) || !value.length || value.length > 16) {
    throw new Error("API configuration requires one to sixteen approved non-production origins");
  }
  return value.map((origin) => {
    let url;
    try { url = new URL(origin); } catch { throw new Error("API origins must be valid origins"); }
    if (url.origin !== origin || !(url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) ||
        url.username || url.password) {
      throw new Error("API origins must be credential-free HTTPS origins or loopback HTTP origins");
    }
    return origin;
  });
}

function visible(value, validator) {
  try { return validator(value); } catch { return ""; }
}

export function liveConfigurationView(profile) {
  const browser = profile.browserAutomation ?? {};
  const mode = browser.mode === "api" ? "api" : "browser";
  const app = profile.applications?.[mode === "api" ? "backend" : "frontend"] ?? {};
  const auth = browser.authentication ?? {};
  const hidden = [["Application startup command", app.command], ["Playwright test command", browser.testCommand],
    ["Sign-in command", auth.command], ["API authentication proof command", auth.proofCommand]]
    .filter(([label, value]) => value && !visible(value, (command) => safeCommand(command, label)))
    .map(([label]) => label);
  return {
    ...(hidden.length ? { hidden } : {}),
    mode,
    appDirectory: visible(app.workingDirectory, (value) => safePath(value, "Application directory")),
    appCommand: visible(app.command, (value) => safeCommand(value, "Application command")),
    port: Number.isInteger(app.port) && app.port > 0 && app.port <= 65535 ? app.port : "",
    healthUrl: visible(app.healthUrl, localUrl),
    testDirectory: visible(browser.workingDirectory, (value) => safePath(value, "Runner directory")),
    testCommand: visible(browser.testCommand, (value) => safeCommand(value, "Runner command")),
    authRequired: typeof auth.required === "boolean" ? auth.required : null,
    authCommand: visible(auth.command, (value) => safeCommand(value, "Sign-in command")),
    authPaths: Array.isArray(auth.statusPaths) ? auth.statusPaths.map((value) =>
      visible(value, (path) => safePath(path, "Authentication path"))).filter(Boolean) : [],
    proofCommand: visible(auth.proofCommand, (value) => safeCommand(value, "API proof command")),
    apiOrigins: Array.isArray(browser.dataSafety?.allowedOrigins)
      ? visible(browser.dataSafety.allowedOrigins, approvedOrigins) || [] : []
  };
}

export function updateLiveConfiguration(profile, input, repository, containedPath) {
  if (!input || !["browser", "api"].includes(input.mode)) { throw new Error("Select browser or API live testing"); }
  const appDirectory = safePath(input.appDirectory, "Application directory");
  const testDirectory = safePath(input.testDirectory, "Runner directory");
  for (const [directory, label] of [[appDirectory, "Application directory"], [testDirectory, "Runner directory"]]) {
    if (!statSync(containedPath(repository, directory, label, { mustExist: true })).isDirectory()) {
      throw new Error(`${label} must be a directory`);
    }
  }
  const appCommand = safeCommand(input.appCommand, "Application command");
  const testCommand = safeCommand(input.testCommand, "Runner command");
  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { throw new Error("Port must be between 1 and 65535"); }
  const healthUrl = localUrl(input.healthUrl);
  if (typeof input.authRequired !== "boolean") { throw new Error("Select whether authentication is required"); }
  const browser = profile.browserAutomation ?? {};
  if (input.mode === "api" && browser.targets !== undefined) {
    throw new Error("API mode cannot be used while hosted browser targets are configured. Remove browserAutomation.targets from the repository profile first.");
  }
  if (input.mode === "api" && browser.validationPhases !== undefined) {
    throw new Error("API mode cannot be used while staged browser validation is configured. Remove browserAutomation.validationPhases from the repository profile first.");
  }
  const authentication = { ...(browser.authentication ?? {}), required: input.authRequired };
  if (input.authRequired) {
    authentication.command = safeCommand(input.authCommand, "Sign-in command");
    if (!Array.isArray(input.authPaths) || !input.authPaths.length || input.authPaths.length > 16) {
      throw new Error("Enter one to sixteen authentication status paths");
    }
    authentication.statusPaths = input.authPaths.map((path) => {
      const local = safePath(path, "Authentication status path");
      containedPath(repository, join(testDirectory, local), "Authentication status path");
      return local;
    });
    if (input.mode === "api") { authentication.proofCommand = safeCommand(input.proofCommand, "API proof command"); }
  }
  const dataSafety = { ...(browser.dataSafety ?? {}), productionAllowed: false };
  if (input.mode === "api") {
    dataSafety.allowedOrigins = approvedOrigins(input.apiOrigins);
    dataSafety.allowedMethods = ["GET", "HEAD", "OPTIONS"];
    dataSafety.policy = "Use approved non-production origins and read-only API requests.";
  } else {
    dataSafety.policy ||= "Use synthetic data and intercept mutating requests.";
  }
  const appName = input.mode === "api" ? "backend" : "frontend";
  return {
    ...profile,
    applications: { ...profile.applications, [appName]: {
      ...profile.applications?.[appName], workingDirectory: appDirectory, command: appCommand, port, healthUrl
    } },
    browserAutomation: {
      ...browser, enabled: true, mode: input.mode, workingDirectory: testDirectory,
      package: "@playwright/test", browser: browser.browser ?? "chromium", testCommand,
      authentication, dataSafety,
      testSynthesis: input.mode === "api"
        ? { ...browser.testSynthesis, enabled: true, defaultDataSource: "non-production-read-only",
          mutationMode: "none", requireScenarioEvidence: true }
        : { enabled: true, defaultDataSource: "synthetic-intercepted", mutationMode: "intercepted",
          requireScenarioEvidence: true, ...browser.testSynthesis }
    }
  };
}
