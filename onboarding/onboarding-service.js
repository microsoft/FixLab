import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { assertContainedWorkspace, containsCredential } from "../security/credential-policy.js";

/** @param {{ home?: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, editorCandidates?: string[], extensionDirectory?: string }} options */
export function inspectSapAdtPrerequisites({
  home = homedir(),
  env = process.env,
  platform = process.platform,
  editorCandidates,
  extensionDirectory = join(home, ".vscode", "extensions")
} = {}) {
  const pathDirectories = (env.PATH || env.Path || "")
    .split(delimiter)
    .filter(Boolean);
  const candidates = editorCandidates ?? (
    platform === "win32"
      ? [
          ...(env.LOCALAPPDATA
            ? [join(env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe")]
            : []),
          ...(env.ProgramFiles
            ? [join(env.ProgramFiles, "Microsoft VS Code", "Code.exe")]
            : []),
          ...pathDirectories.map((directory) =>
            join(dirname(directory), "Code.exe")
          )
        ]
      : platform === "darwin"
        ? ["/Applications/Visual Studio Code.app/Contents/MacOS/Electron"]
        : pathDirectories.map((directory) => join(directory, "code"))
  );
  const executable = candidates.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? null;

  let extensionInstalled = false;
  try {
    for (const entry of readdirSync(extensionDirectory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^sapse\.adt-vscode-/i.test(entry.name)) {
        continue;
      }
      const manifest = join(extensionDirectory, entry.name, "package.json");
      try {
        const stats = lstatSync(manifest);
        if (!stats.isFile() || stats.size > 1024 * 1024) {
          continue;
        }
        const metadata = JSON.parse(readFileSync(manifest, "utf8"));
        if (
          metadata.publisher?.toLowerCase() === "sapse" &&
          metadata.name?.toLowerCase() === "adt-vscode"
        ) {
          extensionInstalled = true;
          break;
        }
      } catch {
        // An unreadable or incomplete extension is not evidence of installation.
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      extensionInstalled = null;
    }
  }
  return {
    vscode: { detected: Boolean(executable), path: executable },
    extension: { installed: extensionInstalled }
  };
}

function isManifest(name) {
  return (
    [
      "package.json",
      "angular.json",
      "CMakeLists.txt",
      "pyproject.toml",
      "pom.xml",
      "build.gradle",
      "build.gradle.kts",
      "go.mod",
      "Cargo.toml",
      "ui5.yaml",
      "manifest.yml",
      "mta.yaml"
    ].includes(name) || name.endsWith(".csproj")
  );
}

  function readDiscoveryFile(root, path) {
    try {
      const file = assertContainedWorkspace(root, path, "discovery file");
      const info = lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) {
        return null;
      }
      const pathFromRoot = relative(realpathSync(root), realpathSync(file));
      if (pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot)) {
        return null;
      }
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  }

  function safeProfileCommand(value) {
    return typeof value === "string" && value.trim() && value.length <= 1000 &&
      !containsCredential(value) && !/https?:\/\/|[\r\n]|\b[A-Za-z_][A-Za-z0-9_]*\s*=/iu.test(value)
      ? value.trim()
      : "";
  }

  function localHealth(value) {
    try {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) &&
        ["localhost", "127.0.0.1"].includes(url.hostname) &&
        !url.username && !url.password && !url.search && !url.hash ? url.href : "";
    } catch {
      return "";
    }
  }

  function projectPort(root, directory) {
    const content = readDiscoveryFile(root, join(directory, "Properties", "launchSettings.json"));
    if (!content) { return null; }
    try {
      const profiles = JSON.parse(content).profiles ?? {};
      const ports = new Set();
      for (const profile of Object.values(profiles)) {
        if (typeof profile?.applicationUrl !== "string") { continue; }
        for (const address of profile.applicationUrl.split(";")) {
          const url = localHealth(address.trim());
          if (url) {
            const port = Number(new URL(url).port);
            if (Number.isInteger(port) && port > 0 && port <= 65535) { ports.add(port); }
          }
        }
      }
      return ports.size === 1 ? [...ports][0] : null;
    } catch {
      return null;
    }
  }

  function packageManager(root, directory, metadata) {
    const declared = typeof metadata.packageManager === "string"
      ? /^(npm|pnpm|yarn)@/u.exec(metadata.packageManager)?.[1] : null;
    if (declared) { return declared; }
    for (const path of [directory, "."]) {
      const detected = [["pnpm", "pnpm-lock.yaml"], ["yarn", "yarn.lock"], ["npm", "package-lock.json"]]
        .filter(([, file]) => {
          try {
            const stats = lstatSync(join(root, path, file));
            return stats.isFile() && !stats.isSymbolicLink();
          } catch { return false; }
        });
      if (detected.length === 1) { return detected[0][0]; }
      if (detected.length > 1) { return null; }
    }
    return "npm";
  }

  export function discoverLiveTestSuggestions(repository, discoveries, profile = null) {
    const root = resolve(repository);
    const applications = [];
    const runners = [];
    const safeDirectory = (value) => {
      if (typeof value !== "string" || !value.trim() || isAbsolute(value) ||
          /^(?:[A-Za-z]:|[/\\])|(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(value)) { return ""; }
      return value.trim();
    };
    for (const [kind, name] of [["browser", "frontend"], ["api", "backend"]]) {
      const application = profile?.applications?.[name];
      const directory = safeDirectory(application?.workingDirectory);
      const command = safeProfileCommand(application?.command);
      if (directory || command) {
        applications.push({
          kind, directory, command,
          port: Number.isInteger(application?.port) && application.port > 0 && application.port <= 65535
            ? application.port : null,
          healthUrl: localHealth(application?.healthUrl),
          source: "Existing repository profile"
        });
      }
    }
    const configuredRunner = profile?.browserAutomation;
    const runnerDirectory = safeDirectory(configuredRunner?.workingDirectory);
    const runnerCommand = safeProfileCommand(configuredRunner?.testCommand);
    if (runnerDirectory || runnerCommand) {
      runners.push({
        kind: configuredRunner?.mode === "api" ? "api" : "browser",
        directory: runnerDirectory,
        command: runnerCommand,
        source: "Existing repository profile"
      });
    }
    const projectCounts = new Map();
    for (const entry of discoveries) {
      if (entry.manifest.endsWith(".csproj")) {
        const directory = dirname(entry.path);
        projectCounts.set(directory, (projectCounts.get(directory) ?? 0) + 1);
      }
    }
    for (const entry of [...discoveries].sort((a, b) => a.path.localeCompare(b.path)).slice(0, 128)) {
      const directory = dirname(entry.path);
      const dir = directory === "." ? "." : directory;
      const content = readDiscoveryFile(root, entry.path);
      if (!content) { continue; }
      if (entry.manifest === "package.json") {
        let metadata;
        try { metadata = JSON.parse(content); } catch { continue; }
        if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) { continue; }
        const dependencies = { ...metadata.dependencies, ...metadata.devDependencies };
        const scripts = metadata.scripts && typeof metadata.scripts === "object"
          ? metadata.scripts : {};
        const manager = packageManager(root, dir, metadata);
        if (!manager) { continue; }
        const command = (name) => `${manager} run ${name}`;
        const start = ["start", "dev"].find((name) => typeof scripts[name] === "string" && scripts[name].trim());
        const frontend = ["react", "react-dom", "next", "vite", "@angular/core", "vue"]
          .some((name) => Object.hasOwn(dependencies, name));
        if (start && frontend) {
          applications.push({ kind: "browser", directory: dir, command: command(start),
            port: null, healthUrl: "", source: `${entry.path}: scripts.${start}` });
        }
        const hasPlaywright = ["@playwright/test", "playwright"].some((name) => Object.hasOwn(dependencies, name));
        const testScript = ["test:e2e", "test:playwright", "e2e", "test"].find((name) =>
          typeof scripts[name] === "string" && /\bplaywright\b/iu.test(scripts[name]));
        if (hasPlaywright && testScript) {
          runners.push({ kind: "both", directory: dir, command: command(testScript),
            source: `${entry.path}: scripts.${testScript}` });
        }
      } else if (entry.manifest.endsWith(".csproj") &&
          /^[A-Za-z0-9._-]+\.csproj$/u.test(entry.manifest)) {
        const isFunction = projectCounts.get(dir) === 1 &&
          (/<AzureFunctionsVersion\b/iu.test(content) ||
            Boolean(readDiscoveryFile(root, join(dir, "host.json"))));
        const isWeb = /<Project\b[^>]*\bSdk\s*=\s*["']Microsoft\.NET\.Sdk\.Web["']/iu.test(content);
        if (isFunction || isWeb) {
          applications.push({
            kind: "api", directory: dir,
            command: isFunction ? "func start" : `dotnet run --project ${entry.manifest}`,
            port: projectPort(root, dir), healthUrl: "", source: entry.path
          });
        }
      }
    }
    return { applications: applications.slice(0, 30), runners: runners.slice(0, 30) };
  }
// Proposals only: each needs evidence in the manifest and stays unverified until a person adds it to testing.runners.
function suggestTestRunners(root, discoveries) {
  const stacks = [
    { id: "node", framework: "node", executable: "npm", args: ["test"],
      matches: (entry) => entry.manifest === "package.json",
      evidence: (content) => {
        try {
          const script = JSON.parse(content)?.scripts?.test;
          return typeof script === "string" && !script.includes("no test specified");
        } catch { return false; }
      } },
    { id: "dotnet", framework: "dotnet", executable: "dotnet", args: ["test"],
      matches: (entry) => entry.manifest.endsWith(".csproj"),
      evidence: (content) => /Microsoft\.NET\.Test\.Sdk/u.test(content) },
    { id: "python", framework: "pytest", executable: "python", args: ["-m", "pytest", "-q"],
      matches: (entry) => entry.manifest === "pyproject.toml",
      evidence: (content) => /\bpytest\b/u.test(content) },
    { id: "maven", framework: "command", executable: "mvn", args: ["test"],
      matches: (entry) => entry.manifest === "pom.xml" },
    { id: "gradle", framework: "command", executable: "gradle", args: ["test"],
      matches: (entry) => ["build.gradle", "build.gradle.kts"].includes(entry.manifest) },
    { id: "go", framework: "command", executable: "go", args: ["test", "./..."],
      matches: (entry) => entry.manifest === "go.mod" },
    { id: "rust", framework: "command", executable: "cargo", args: ["test"],
      matches: (entry) => entry.manifest === "Cargo.toml" },
    { id: "cpp", framework: "command", executable: "ctest",
      args: ["--test-dir", "build", "--output-on-failure"],
      matches: (entry) => entry.manifest === "CMakeLists.txt",
      evidence: (content) => /\b(?:enable_testing\s*\(|include\s*\(\s*CTest\b)/iu.test(content) }
  ];
  const depth = (directory) => directory === "." ? 0 : directory.split(/[\\/]/u).length;
  const runners = [];
  for (const stack of stacks) {
    const directories = [];
    const matches = discoveries.filter(stack.matches)
      .map((entry) => ({ entry, directory: dirname(entry.path).replaceAll("\\", "/") }))
      .sort((a, b) => depth(a.directory) - depth(b.directory) || a.directory.localeCompare(b.directory));
    for (const { entry, directory } of matches) {
      // A parent project already runs its nested modules.
      if (directories.some((parent) => parent === "." || directory === parent ||
          directory.startsWith(`${parent}/`))) {
        continue;
      }
      if (stack.evidence && !stack.evidence(readDiscoveryFile(root, entry.path) ?? "")) {
        continue;
      }
      directories.push(directory);
      runners.push({
        id: directories.length === 1 ? stack.id : `${stack.id}-${directories.length}`,
        framework: stack.framework,
        workingDirectory: directory,
        command: { executable: stack.executable, args: [...stack.args] },
        testPatterns: []
      });
    }
  }
  return runners.slice(0, 20);
}

export function scanRepositoryCapabilities(repository) {
  const root = resolve(repository);
  if (!existsSync(root)) {
    throw new Error("repository does not exist");
  }
  const discoveries = [];
  const ignored = new Set(["node_modules", ".git", "dist", "build", "coverage", "target", "vendor", ".venv", "venv"]);

  function visit(directory, depth) {
    if (depth > 3) {
      return;
    }
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (!entry.isDirectory() && isManifest(entry.name)) {
        const path = join(directory, entry.name);
        assertContainedWorkspace(root, path, "manifest path");
        discoveries.push({
          manifest: entry.name,
          path: path === root ? entry.name : path.slice(root.length + 1)
        });
      } else if (entry.isDirectory() && !ignored.has(entry.name)) {
        visit(join(directory, entry.name), depth + 1);
      }
    }
  }
  visit(root, 0);

  const components = discoveries.map((discovery, index) => {
    let technology = "unknown";
    if (discovery.manifest === "package.json") {
      technology = "node";
    }
    if (discovery.manifest === "angular.json") {
      technology = "angular";
    }
    if (discovery.manifest.endsWith(".csproj")) {
      technology = "dotnet";
    }
    if (discovery.manifest === "CMakeLists.txt") {
      technology = "cpp";
    }
    if (discovery.manifest === "pyproject.toml") {
      technology = "python";
    }
    if (["pom.xml", "build.gradle", "build.gradle.kts"].includes(discovery.manifest)) {
      technology = "java";
    }
    if (discovery.manifest === "go.mod") {
      technology = "go";
    }
    if (discovery.manifest === "Cargo.toml") {
      technology = "rust";
    }
    if (discovery.manifest === "ui5.yaml") {
      technology = "sap-fiori";
    }
    if (["manifest.yml", "mta.yaml"].includes(discovery.manifest)) {
      technology = "sap-btp";
    }
    return {
      id: `${technology}-${index + 1}`,
      technology,
      path: dirname(discovery.path)
    };
  });

  return {
    schemaVersion: 2,
    workspaceType: "repository",
    provider: null,
    guidance: {
      discoverLocalInstructions: true,
      discoverInstalledSkills: true,
      externalSkillSources: [],
      allowGenericGuidance: true
    },
    ai: {
      defaultModel: null,
      taskModels: {}
    },
    components,
    discoveries,
    suggestedTestRunners: suggestTestRunners(root, discoveries),
    approvalRequired: true
  };
}
