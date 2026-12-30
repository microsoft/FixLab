import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { configuredValidationEnvironments, validateTargetEnvironment } from "./validation-environments.js";
import { assertSafeUrl } from "../security/credential-policy.js";
export { configuredValidationEnvironments, validateTargetEnvironment } from "./validation-environments.js";

export function canonicalBrowserStatePath(path, workingDirectory) {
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

export const canonicalStatePath = canonicalBrowserStatePath;

export function configuredBrowserWriteScopes(profile) {
  const configured = profile.browserAutomation?.dataSafety?.browserWrites ?? {};
  if (!configured || typeof configured !== "object" || Array.isArray(configured) ||
      Object.keys(configured).length > 3 ||
      (Object.keys(configured).length > 0 && profile.browserAutomation.dataSafety.productionAllowed !== false)) {
    throw new Error("Browser update settings must map DEV, SIT or UAT to explicit API scopes.");
  }
  const environments = configuredValidationEnvironments(profile).map((value) => value.toLowerCase());
  const result = {};
  const prefixes = [];
  for (const [environment, scope] of Object.entries(configured)) {
    if (!["dev", "sit", "uat"].includes(environment) || !environments.includes(environment) ||
        !scope || typeof scope !== "object" || Array.isArray(scope) ||
        Object.keys(scope).some((key) => !["enabled", "baseUrls", "methods"].includes(key)) ||
        typeof scope.enabled !== "boolean" ||
        !Array.isArray(scope.baseUrls) || scope.baseUrls.length > 8 ||
        (scope.enabled && !scope.baseUrls.length) ||
        !Array.isArray(scope.methods) || !scope.methods.length || scope.methods.length > 3 ||
        scope.methods.some((method) => !["POST", "PUT", "PATCH"].includes(method)) ||
        new Set(scope.methods).size !== scope.methods.length) {
      throw new Error("Browser updates require an approved DEV/SIT/UAT environment, an enabled flag, API bases and POST/PUT/PATCH methods.");
    }
    const baseUrls = scope.baseUrls.map((value) => {
      if (typeof value !== "string" || !value || value.length > 2000 ||
          /\\|%(?:2f|5c|2e)|\/\.\.?(?:\/|$)/iu.test(value)) {
        throw new Error("Browser update API bases must be bounded, unambiguous HTTPS URLs.");
      }
      const url = new URL(value);
      const labels = `${url.hostname}${url.pathname}`.toLowerCase().split(/[./_-]/u)
        .map((label) => label === "development" ? "dev" : label);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
        throw new Error("Browser update API bases require credential-free HTTPS URLs without queries.");
      }
      if (!/^\/[A-Za-z0-9._~/-]*$/u.test(url.pathname) ||
          ["prod", "prd", "production"].some((label) => labels.includes(label)) ||
          !labels.includes(environment) ||
          ["dev", "ppe", "sit", "uat", "stage", "staging"]
            .some((label) => labels.includes(label) && label !== environment)) {
        throw new Error("Browser update API bases must identify only their selected non-production environment.");
      }
      const base = `${url.href.replace(/\/+$/u, "")}/`;
      if (prefixes.some((existing) => existing.environment !== environment &&
          (existing.url.startsWith(base) || base.startsWith(existing.url)))) {
        throw new Error("Browser update API scopes must not overlap between environments.");
      }
      prefixes.push({ environment, url: base });
      return base;
    });
    result[environment] = { enabled: scope.enabled, baseUrls: [...new Set(baseUrls)], methods: [...scope.methods] };
  }
  return result;
}

export function browserTargetWriteMode(target) {
  return target?.writeScope?.enabled ? "approved-write" : "none";
}

export function updateBrowserSettings(profile, rows, repository) {
  if (!Array.isArray(rows) || rows.length > 3) {
    throw new Error("Live-test settings require at most three DEV/SIT/UAT environment rows.");
  }
  const next = structuredClone(profile);
  if (!next.browserAutomation || next.browserAutomation.enabled === false ||
      next.browserAutomation.dataSafety?.productionAllowed !== false) {
    throw new Error("Configure a non-production browser profile before saving live-test access.");
  }
  next.browserAutomation.targets ??= {};
  next.browserAutomation.dataSafety.browserWrites ??= {};
  const seen = new Set();
  for (const row of rows) {
    if (!row || !["dev", "sit", "uat"].includes(row.environment) || seen.has(row.environment) ||
        typeof row.allowUpdates !== "boolean" || typeof row.url !== "string") {
      throw new Error("Each live-test environment must be a unique DEV, SIT or UAT row with explicit update access.");
    }
    const environment = row.environment;
    seen.add(environment);
    if (!row.url.trim() && !row.allowUpdates && !row.targetId) { continue; }
    const id = row.targetId || `hosted-${environment}`;
    if (!/^[a-z][a-z0-9-]{0,31}$/u.test(id) || id === "local") {
      throw new Error("Live-test target IDs must be bounded lowercase identifiers.");
    }
    const previous = Object.hasOwn(next.browserAutomation.targets, id) ? next.browserAutomation.targets[id] : null;
    if (previous && previous.environment.toLowerCase() !== environment) {
      throw new Error("An existing live target cannot be reassigned to another environment.");
    }
    if (!configuredValidationEnvironments(next).some((value) => value.toLowerCase() === environment)) {
      if (Array.isArray(next.environments)) { next.environments.push(environment); }
      else { next.environments = { ...next.environments, [environment]: {} }; }
    }
    next.browserAutomation.targets[id] = {
      environment,
      url: row.url.trim(),
      statusPaths: previous?.statusPaths ?? [
        `.auth/${environment}/${id}/state.json`,
        `.auth/${environment}/${id}/session.json`,
        `.auth/${environment}/${id}/edge-profile`
      ]
    };
    next.browserAutomation.dataSafety.browserWrites[environment] = {
      enabled: row.allowUpdates,
      baseUrls: row.baseUrls,
      methods: row.methods ?? ["POST", "PUT", "PATCH"]
    };
  }
  configuredBrowserTargets(next, repository);
  return next;
}

export function browserAuthenticationProtectedPaths(profile, repository) {
  const browser = profile.browserAutomation ?? {};
  const local = [browser.authentication, browser.apiAuthentication]
    .flatMap(authentication => authentication?.statusPaths ?? []);
  if (local.some(path => typeof path !== "string")) {
    throw new Error("Authentication status paths must be an array of strings.");
  }
  const workingDirectory = resolve(repository, browser.workingDirectory ??
    profile.applications?.frontend?.workingDirectory ?? ".");
  return [
    ...local,
    ...Object.values(configuredBrowserTargets(profile, repository)).flatMap(target => target.statusPaths)
  ].map(path => canonicalBrowserStatePath(path, workingDirectory));
}

function overlaps(a, b) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function configuredBrowserTargets(profile, repository = process.cwd()) {
  const writeScopes = configuredBrowserWriteScopes(profile);
  const targets = profile.browserAutomation?.targets;
  if (targets === undefined) { return {}; }
  if (!targets || typeof targets !== "object" || Array.isArray(targets) ||
      Object.keys(targets).length > 8 || profile.browserAutomation.mode === "api" ||
      profile.browserAutomation.enabled === false ||
      profile.browserAutomation.dataSafety?.productionAllowed !== false) {
    throw new Error("Hosted browser targets require at most eight explicitly non-production UI targets.");
  }
  const environments = configuredValidationEnvironments(profile);
  const localStatePaths = profile.browserAutomation.authentication?.statusPaths ?? [];
  if (!Array.isArray(localStatePaths) || localStatePaths.some(path => typeof path !== "string")) {
    throw new Error("Local authentication status paths must be an array of strings before configuring hosted targets.");
  }
  const workingDirectory = resolve(repository, profile.browserAutomation.workingDirectory ??
    profile.applications?.frontend?.workingDirectory ?? ".");
  const canonicalWorkingDirectory = canonicalBrowserStatePath(".", workingDirectory);
  const stateRoot = canonicalWorkingDirectory.endsWith("/")
    ? canonicalWorkingDirectory : `${canonicalWorkingDirectory}/`;
  const statePaths = localStatePaths.map(path => canonicalBrowserStatePath(path, workingDirectory));
  const normalizedTargets = {};
  for (const [id, target] of Object.entries(targets)) {
    if (!/^[a-z][a-z0-9-]{0,31}$/u.test(id) || id === "local" ||
        !target || typeof target !== "object" || Array.isArray(target) ||
        Object.keys(target).some(key => !["environment", "url", "statusPaths"].includes(key)) ||
        typeof target.environment !== "string" ||
        !environments.some(environment => environment.toLowerCase() === target.environment.trim().toLowerCase()) ||
        /^(?:prod|prd|production|live|local)$/iu.test(target.environment.trim())) {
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
        target.statusPaths.length > 8 || target.statusPaths.some(path =>
          typeof path !== "string" || !path || path.length > 500 || path !== path.trim() ||
          !path.replaceAll("\\", "/").split("/").some(part => part && part !== ".") ||
          /[\u0000-\u001f]|^[\\/]|:|(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(path))) {
      throw new Error("Hosted browser targets require repository-contained authentication status paths.");
    }
    for (const path of target.statusPaths.map(path => canonicalBrowserStatePath(path, workingDirectory))) {
      if (path === canonicalWorkingDirectory || !path.startsWith(stateRoot)) {
        throw new Error("Hosted authentication status paths must remain contained within their working directory.");
      }
      if (statePaths.some(existing => overlaps(path, existing))) {
        throw new Error("Hosted authentication status paths must be separate from local and other target state.");
      }
      statePaths.push(path);
    }
    normalizedTargets[id] = { ...target, url: url.origin,
      environment: validateTargetEnvironment(target.environment, environments),
      writeScope: writeScopes[target.environment.trim().toLowerCase()] ?? null };
  }
  return normalizedTargets;
}

export function selectedBrowserTarget(profile, id = "", environment, mode, repository = process.cwd()) {
  const targets = configuredBrowserTargets(profile, repository);
  if (id === "" || id === "local" || id === undefined) { return null; }
  if (typeof id !== "string" || !Object.hasOwn(targets, id)) {
    throw new Error("Select a profile-approved browserTarget, not an arbitrary URL.");
  }
  const target = targets[id];
  if (mode !== "playwright-only" ||
      validateTargetEnvironment(environment, configuredValidationEnvironments(profile)) !== target.environment) {
    throw new Error("Hosted browser targets require a browser-only job in their explicitly selected environment.");
  }
  return { id, ...target };
}

export function suppliedBrowserOrigins(texts) {
  const origins = new Set();
  for (const text of texts) {
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`\\]+/giu)) {
      let url;
      try { url = new URL(match[0].replace(/[),.;]+$/u, "")); }
      catch (error) {
        if (!(error instanceof TypeError)) { throw error; }
        continue;
      }
      assertSafeUrl(url.href);
      origins.add(url.origin);
    }
  }
  return origins;
}

export function matchSuppliedBrowserTarget(profile, texts, repository) {
  const targets = configuredBrowserTargets(profile, repository);
  const origins = suppliedBrowserOrigins(texts);
  const matches = Object.entries(targets).filter(([, target]) => origins.has(target.url));
  if (matches.length > 1) {
    throw new Error("Supplied tests name multiple live sites. Select an explicit application target.");
  }
  return matches.length ? { id: matches[0][0], ...matches[0][1] } : null;
}
