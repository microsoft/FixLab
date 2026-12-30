import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// Compares only direct dependencies, which is enough to catch an install left behind by a lock update.
function directoryDrift(directory) {
  let packages;
  try {
    packages = readJson(join(directory, "package-lock.json")).packages;
  } catch {
    return [];
  }
  const manifest = packages?.[""] ?? {};
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).flatMap((name) => {
    const locked = packages[`node_modules/${name}`];
    if (!locked?.version || locked.link || locked.optional || locked.devOptional) { return []; }
    let installed = null;
    try {
      installed = readJson(join(directory, "node_modules", name, "package.json")).version;
    } catch {
      // Reported below as not installed.
    }
    return installed === locked.version ? [] : [{ name, locked: locked.version, installed }];
  });
}

export function staleDependencies(repository, profile = {}) {
  const root = realpathSync(repository);
  const configured = [".", profile.browserAutomation?.workingDirectory,
    ...Object.values(profile.applications ?? {}).map((application) => application?.workingDirectory)];
  const directories = new Set();
  for (const value of configured) {
    if (typeof value !== "string") { continue; }
    try {
      const directory = realpathSync(resolve(root, value));
      const relation = relative(root, directory);
      if (!relation.startsWith("..") && !isAbsolute(relation)) { directories.add(directory); }
    } catch {
      // A missing working directory has nothing to check.
    }
  }
  return [...directories].flatMap((directory) => {
    const packages = directoryDrift(directory);
    if (!packages.length) { return []; }
    let linked = false;
    try { linked = lstatSync(join(directory, "node_modules")).isSymbolicLink(); } catch { /* Not installed yet. */ }
    return [{ directory: relative(root, directory).replaceAll("\\", "/") || ".", linked, packages }];
  });
}

export function staleDependencyNotice(drift) {
  return drift.map(({ directory, linked, packages }) => {
    const examples = packages.slice(0, 3).map(({ name, locked, installed }) =>
      `${name} ${installed ? `installed ${installed}` : "missing"}, locked ${locked}`).join("; ");
    const more = packages.length > 3 ? `; and ${packages.length - 3} more` : "";
    const action = linked
      ? "node_modules is a linked folder shared with another checkout, so do not reinstall through it; tell the user."
      : "Run `npm ci` there before building or testing. If it fails, report why instead of testing against the old packages.";
    return `Installed packages in '${directory}' do not match package-lock.json (${examples}${more}). ${action}`;
  }).join("\n");
}
