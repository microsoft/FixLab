import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

export function configuredValidationEnvironments(profile) {
  const configured = Array.isArray(profile?.environments)
    ? profile.environments
    : Object.keys(profile?.environments ?? {});
  const seen = new Set();
  return configured.filter((value) => {
    if (typeof value !== "string") { return false; }
    const normalized = value.trim().toLowerCase();
    if (!normalized || value.trim().length > 64 ||
        ["prod", "prd", "production"].includes(normalized) || seen.has(normalized)) {
      return false;
    }
    seen.add(normalized);
    return true;
  }).map((value) => value.trim());
}

export function validateTargetEnvironment(value, environments) {
  if (value === undefined || value === null || value === "") { return ""; }
  if (typeof value !== "string") { throw new Error("targetEnvironment must be a string"); }
  const requested = value.trim();
  if (["prod", "prd", "production"].includes(requested.toLowerCase())) {
    throw new Error("targetEnvironment must be a non-production environment");
  }
  const selected = environments.find((environment) => environment.toLowerCase() === requested.toLowerCase());
  if (!selected) {
    throw new Error("targetEnvironment must be one of the repository profile environments");
  }
  return selected;
}

function canonicalStatePath(path, workingDirectory) {
  const absolute = resolve(workingDirectory, path.replaceAll("\\", sep).replaceAll("/", sep));
  let parent = absolute;
  const suffix = [];
  for (;;) {
    try {
      const canonical = resolve(realpathSync(parent), ...suffix).replaceAll("\\", "/");
      return process.platform === "win32" ? canonical.toLowerCase() : canonical;
    } catch (error) {
      if (error.code !== "ENOENT") { throw error; }
      if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error("Authentication state has an unresolvable symbolic link.");
      }
      const next = dirname(parent);
      if (next === parent) { throw error; }
      suffix.unshift(parent.slice(next.length).replace(/^[\\/]/u, ""));
      parent = next;
    }
  }
}

export function configuredBrowserTargets(profile, repository) {
  const targets = profile.browserAutomation?.targets;
  if (targets === undefined) { return {}; }
  if (!targets || typeof targets !== "object" || Array.isArray(targets) ||
      Object.keys(targets).length > 8 || profile.browserAutomation.mode === "api" ||
      profile.browserAutomation.enabled === false ||
      profile.browserAutomation.dataSafety?.productionAllowed !== false) {
    throw new Error("Hosted browser targets require at most eight explicitly non-production UI targets.");
  }
  const environments = configuredValidationEnvironments(profile);
  const localPaths = profile.browserAutomation.authentication?.statusPaths ?? [];
  if (!Array.isArray(localPaths) || localPaths.some((path) => typeof path !== "string")) {
    throw new Error("Authentication status paths must be an array of strings.");
  }
  const workingDirectory = resolve(repository, profile.browserAutomation.workingDirectory ??
    profile.applications?.frontend?.workingDirectory ?? ".");
  const stateRoot = canonicalStatePath(".", workingDirectory).replace(/\/?$/u, "/");
  const statePaths = localPaths.map((path) => canonicalStatePath(path, workingDirectory));
  const normalized = {};
  for (const [id, target] of Object.entries(targets)) {
    if (!/^[a-z][a-z0-9-]{0,31}$/u.test(id) || id === "local" ||
        !target || typeof target !== "object" || Array.isArray(target) ||
        Object.keys(target).some((key) => !["environment", "url", "statusPaths"].includes(key)) ||
        typeof target.environment !== "string" ||
        !environments.some((environment) => environment.toLowerCase() === target.environment.trim().toLowerCase()) ||
        !/^(?:dev|development|test|sit|uat|ppe)$/iu.test(target.environment)) {
      throw new Error("Each hosted browser target requires a named, profile-approved non-production environment.");
    }
    if (typeof target.url !== "string" || target.url.length > 2000) {
      throw new Error("Hosted browser targets require exact credential-free HTTPS origins.");
    }
    const url = new URL(target.url);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        url.pathname !== "/" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw new Error("Hosted browser targets require exact credential-free HTTPS origins.");
    }
    if (!Array.isArray(target.statusPaths) || !target.statusPaths.length ||
        target.statusPaths.length > 8 || target.statusPaths.some((path) =>
          typeof path !== "string" || !path || path.length > 500 || path !== path.trim() ||
          !path.replaceAll("\\", "/").split("/").some((part) => part && part !== ".") ||
          /[\u0000-\u001f]|^[\\/]|:|(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(path))) {
      throw new Error("Hosted browser targets require repository-contained authentication status paths.");
    }
    for (const path of target.statusPaths.map((value) => canonicalStatePath(value, workingDirectory))) {
      if (!path.startsWith(stateRoot)) {
        throw new Error("Hosted authentication state must remain inside its working directory.");
      }
      if (statePaths.some((existing) => path === existing ||
          path.startsWith(`${existing}/`) || existing.startsWith(`${path}/`))) {
        throw new Error("Hosted authentication state must be separate from local and other target state.");
      }
      statePaths.push(path);
    }
    normalized[id] = {
      ...target, url: url.origin,
      environment: validateTargetEnvironment(target.environment, environments)
    };
  }
  return normalized;
}

export function selectedBrowserTarget(profile, id, environment, mode, repository) {
  const targets = configuredBrowserTargets(profile, repository);
  if (id === "" || id === "local" || id === undefined) { return null; }
  if (typeof id !== "string" || !Object.hasOwn(targets, id)) {
    throw new Error("Select a profile-approved browserTarget, not an arbitrary URL.");
  }
  const target = targets[id];
  if (mode !== "playwright-only" ||
      validateTargetEnvironment(environment, configuredValidationEnvironments(profile)) !== target.environment) {
    throw new Error("Live-site targets require Playwright validation only and their approved environment.");
  }
  return { id, ...target };
}

export function matchSuppliedBrowserTarget(profile, texts, repository) {
  const targets = configuredBrowserTargets(profile, repository);
  const origins = new Set();
  for (const text of texts) {
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`\\]+/giu)) {
      let url;
      try { url = new URL(match[0].replace(/[),.;]+$/u, "")); }
      catch (error) {
        if (!(error instanceof TypeError)) { throw error; }
        continue;
      }
      if (url.username || url.password) {
        throw new Error("Supplied test URLs must not contain credentials.");
      }
      origins.add(url.origin);
    }
  }
  const matches = Object.entries(targets).filter(([, target]) => origins.has(target.url));
  if (matches.length > 1) {
    throw new Error("Supplied tests name multiple live sites. Select an explicit application target.");
  }
  return matches.length ? { id: matches[0][0], ...matches[0][1] } : null;
}
