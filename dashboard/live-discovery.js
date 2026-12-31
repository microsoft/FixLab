import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const ignored = new Set([".git", ".github", ".auth", "node_modules", "dist", "build", "coverage", "bin", "obj"]);

function readBounded(root, path) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) { return ""; }
    const local = relative(root, realpathSync(path));
    if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) { return ""; }
    return readFileSync(path, "utf8");
  } catch { return ""; }
}

function safeFileExists(root, path) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) { return false; }
    const local = relative(root, realpathSync(path));
    return local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
  } catch { return false; }
}

function portFromLaunchSettings(root, directory) {
  try {
    const profiles = JSON.parse(readBounded(root, join(directory, "Properties", "launchSettings.json"))).profiles ?? {};
    const ports = new Set();
    for (const profile of Object.values(profiles)) {
      if (typeof profile?.applicationUrl !== "string") { continue; }
      for (const address of profile.applicationUrl.split(";")) {
        try {
          const url = new URL(address.trim());
          if (["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1"].includes(url.hostname) &&
              !url.username && !url.password && !url.search && !url.hash && Number(url.port) > 0) {
            ports.add(Number(url.port));
          }
        } catch { /* Invalid addresses are not suggestions. */ }
      }
    }
    return ports.size === 1 ? [...ports][0] : null;
  } catch { return null; }
}

export function discoverLiveTests(repository) {
  const root = realpathSync(resolve(repository));
  const manifests = [];
  let visited = 0;
  function visit(directory, depth) {
    if (depth > 3 || visited >= 500) { return; }
    visited += 1;
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 500)) {
      if (entry.isSymbolicLink()) { continue; }
      const path = join(directory, entry.name);
      if (entry.isDirectory() && !ignored.has(entry.name)) { visit(path, depth + 1); }
      if (entry.isFile() && (entry.name === "package.json" || /^[A-Za-z0-9._-]+\.csproj$/u.test(entry.name)) &&
          manifests.length < 128) {
        manifests.push(path);
      }
    }
  }
  visit(root, 0);
  const applications = [];
  const runners = [];
  for (const path of manifests) {
    const content = readBounded(root, path);
    if (!content) { continue; }
    const directory = dirname(path);
    const local = relative(root, directory) || ".";
    const source = relative(root, path);
    if (basename(path) === "package.json") {
      let metadata;
      try { metadata = JSON.parse(content); } catch { continue; }
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) { continue; }
      const deps = { ...metadata.dependencies, ...metadata.devDependencies };
      const scripts = metadata.scripts && typeof metadata.scripts === "object" ? metadata.scripts : {};
      let manager = typeof metadata.packageManager === "string"
        ? /^(npm|pnpm|yarn)@/u.exec(metadata.packageManager)?.[1] : null;
      if (!manager) {
        for (const location of [directory, root]) {
          const locks = [["npm", "package-lock.json"], ["pnpm", "pnpm-lock.yaml"], ["yarn", "yarn.lock"]]
            .filter(([, name]) => safeFileExists(root, join(location, name)));
          if (locks.length > 1) { manager = "ambiguous"; break; }
          if (locks.length === 1) { manager = locks[0][0]; break; }
        }
        manager ??= "npm";
      }
      if (manager === "ambiguous") { continue; }
      const start = ["start", "dev"].find((name) => typeof scripts[name] === "string" && scripts[name].trim());
      if (start && ["react", "react-dom", "next", "vite", "@angular/core", "vue"].some((name) => Object.hasOwn(deps, name))) {
        applications.push({ kind: "browser", directory: local, command: `${manager} run ${start}`, port: null, healthUrl: "", source: `${source}: scripts.${start}` });
      }
      const script = ["test:e2e", "test:playwright", "e2e", "test"].find((name) =>
        typeof scripts[name] === "string" && /\bplaywright\b/iu.test(scripts[name]));
      if (script && ["@playwright/test", "playwright"].some((name) => Object.hasOwn(deps, name))) {
        runners.push({ kind: "both", directory: local, command: `${manager} run ${script}`, source: `${source}: scripts.${script}` });
      }
    } else {
      const isFunction = /<AzureFunctionsVersion\b/iu.test(content) || Boolean(readBounded(root, join(directory, "host.json")));
      const isWeb = /<Project\b[^>]*\bSdk\s*=\s*["']Microsoft\.NET\.Sdk\.Web["']/iu.test(content);
      const projectCount = manifests.filter((entry) => dirname(entry) === directory && entry.endsWith(".csproj")).length;
      if (isWeb || (isFunction && projectCount === 1)) {
        applications.push({ kind: "api", directory: local,
          command: isFunction ? "func start" : `dotnet run --project ${basename(path)}`,
          port: portFromLaunchSettings(root, directory), healthUrl: "", source });
      }
    }
  }
  return { applications: applications.slice(0, 30), runners: runners.slice(0, 30) };
}
