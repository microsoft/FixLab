import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
const required = [
  "bin/fixlab.js",
  "mcp/server.js",
  "dashboard/server.js",
  "templates/repository-profile.json",
  "integrations/provider-registry.js",
  "integrations/guidance-resolver.js",
  "core/capability-registry.js",
  "onboarding/onboarding-service.js",
  "security/credential-policy.js",
  "docs/installation.md",
  "docs/getting-started.md"
];

const result = spawnSync(
  "npm",
  ["pack", "--dry-run", "--ignore-scripts", "--json"],
  {
    encoding: "utf8",
    shell: process.platform === "win32",
    windowsHide: true
  }
);
if (result.status !== 0) {
  throw new Error(result.stderr?.trim() || "npm pack --dry-run failed");
}

let pack;
try {
  [pack] = JSON.parse(result.stdout);
} catch (error) {
  throw new Error(`could not parse npm pack output: ${error.message}`);
}

const files = new Set(pack.files.map((file) => file.path));
const missing = required.filter((path) => !files.has(path));
if (missing.length > 0) {
  throw new Error(`package missing required files: ${missing.join(", ")}`);
}
if (packageJson.bin?.fixlab !== "bin/fixlab.js") {
  throw new Error("package bin entry fixlab must resolve to bin/fixlab.js");
}
if (packageJson.bin?.["fixlab-mcp"] !== "mcp/server.js") {
  throw new Error("package bin entry fixlab-mcp must resolve to mcp/server.js");
}

console.log(
  `Package content check passed (${pack.files.length} files, ${pack.unpackedSize} bytes unpacked).`
);
