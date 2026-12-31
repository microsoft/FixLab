import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import test, { mock } from "node:test";
import {
  newPermissionRequest,
  permissionRequest,
  reviewPermissionDirectory,
  runtimePermissionDenialLine,
  verifyPermissionDirectory
} from "../dashboard/runtime-permissions.js";
import { authorize, createAuthorizationGrant, revokeAttemptGrants } from "../security/authorization-policy.js";
import { assertSafeUrl, containsCredential, redactCredentials } from "../security/credential-policy.js";
import { readApprovedGuidanceFile, resolveGuidance } from "../integrations/guidance-resolver.js";
import { liveConfigurationView, updateLiveConfiguration } from "../dashboard/live-configuration.js";
import { configuredTestRunners } from "../dashboard/testing.js";
import { runRegisteredCommand } from "../runners/command-runner.js";

test("attempt grants cannot be forged, mutated, or reused after revocation", () => {
  const identity = { capability: "read", ownerId: "owner", attemptId: "test-revocation" };
  const grant = createAuthorizationGrant(identity);
  assert.equal(authorize({ ...identity, grant }), true);
  assert.equal(authorize({ ...identity, grant: { ...grant } }), false);
  assert.throws(() => { grant.expiresAt = "2999-01-01T00:00:00Z"; }, TypeError);
  revokeAttemptGrants(identity.attemptId);
  assert.equal(authorize({ ...identity, grant }), false);
});

test("credential policy redacts JSON and rejects URL userinfo and sensitive command flags", () => {
  const json = JSON.stringify({ token: "synthetic-value" });
  assert.equal(containsCredential(json), true);
  assert.doesNotMatch(redactCredentials({ token: "synthetic-value" }), /synthetic-value/);
  assert.throws(() => assertSafeUrl("https://synthetic-value@example.test/"), /credential-bearing/);
  assert.throws(() => assertSafeUrl("https://example.test/callback?code=synthetic-value"), /credential-bearing/);
  assert.equal(assertSafeUrl("https://example.test/").hostname, "example.test");
  const profile = { applications: { frontend: { command: "node login.js --token synthetic-value" } } };
  assert.equal(liveConfigurationView(profile).appCommand, "");
  const input = {
    mode: "browser", appDirectory: ".", testDirectory: ".", appCommand: "node login.js --password synthetic-value",
    testCommand: "npm test", port: 3000, healthUrl: "http://127.0.0.1:3000", authRequired: false
  };
  assert.throws(() => updateLiveConfiguration({}, input, tmpdir(), (root) => root), /without credentials/);
  assert.throws(() => updateLiveConfiguration({ browserAutomation: { targets: {} } },
    { ...input, mode: "api", appCommand: "npm start" }, tmpdir(), (root) => root), /hosted browser targets/);
});

test("credential formats and authentication schemes are detected and fully redacted", () => {
  const personalAccessToken = "ghp_" + "a".repeat(36);
  const apiKey = "AIza" + "B".repeat(35);
  const bearer = "synthetic-bearer-value-123456";
  for (const credential of [personalAccessToken, apiKey, "github_pat_" + "c".repeat(22) + "_" + "d".repeat(59)]) {
    assert.equal(containsCredential(credential), true);
    assert.doesNotMatch(redactCredentials(credential), new RegExp(credential, "u"));
  }
  for (const command of [
    "node login.js --access-token " + personalAccessToken,
    "node login.js --api-key=" + apiKey,
    "node login.js --api-key " + bearer
  ]) {
    assert.equal(containsCredential(command), true, command);
  }
  const redacted = redactCredentials("Authorization: Bearer " + bearer + "; Bearer " + bearer);
  assert.doesNotMatch(redacted, new RegExp(bearer, "u"));
  assert.equal(redacted, "[REDACTED]; [REDACTED]");
  for (const scheme of ["Negotiate", "NTLM"]) {
    const header = `Authorization: ${scheme} synthetic-ticket\nNext: retained`;
    assert.equal(containsCredential(header), true);
    assert.equal(redactCredentials(header), "[REDACTED]\nNext: retained");
  }
  for (const name of ["Cookie", "Set-Cookie"]) {
    const header = `${name}: theme=light; session=synthetic-session-value\nNext: retained`;
    assert.equal(containsCredential(header), true);
    assert.equal(redactCredentials(header), "[REDACTED]\nNext: retained");
  }
  for (const key of ["AccountKey", "SharedAccessKey", "AccessKey", "Pwd"]) {
    const connection = `AccountName=example;${key}=synthetic-private-key`;
    assert.equal(containsCredential(connection), true);
    assert.doesNotMatch(redactCredentials(connection), /synthetic-private-key/u);
  }
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c2lnbmF0dXJl";
  assert.equal(containsCredential(jwt), true);
  assert.doesNotMatch(redactCredentials(jwt), /c2lnbmF0dXJl/u);
});

test("quoted passwords, database URLs and fragment tokens are treated as credentials", () => {
  for (const password of ["prefix'synthetic-private-suffix", "prefix\"synthetic-private-suffix"]) {
    assert.doesNotMatch(redactCredentials({ password }), /synthetic-private-suffix/);
  }
  const database = "postgresql://test-user:synthetic-db-password@db.example.test/test";
  assert.equal(containsCredential(database), true);
  assert.doesNotMatch(redactCredentials(database), /synthetic-db-password/);
  assert.equal(containsCredential("ssh://git@example.test/repository.git"), false);
  for (const hash of ["#id_token=synthetic-value", "#/callback?code=synthetic-value"]) {
    assert.throws(() => assertSafeUrl(`https://example.test/${hash}`), /credential-bearing/);
  }
  assert.equal(assertSafeUrl("https://example.test/#/items?view=all").hostname, "example.test");
});

test("a timed-out command is reported only after its process tree has stopped", async () => {
  const directory = mkdtempSync(join(tmpdir(), "fixlab-timeout-"));
  const pidFile = join(directory, "child.pid");
  const script = `const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
    require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);`;
  try {
    await assert.rejects(runRegisteredCommand({ executable: process.execPath, args: ["-e", script], timeoutMs: 3000 }),
      /timed out after 3000ms$/);
    const grandchild = Number(fs.readFileSync(pidFile, "utf8"));
    assert.throws(() => process.kill(grandchild, 0), { code: "ESRCH" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("testing runners reject credential arguments and expose only executable inputs", () => {
  const runner = { id: "unit", framework: "node", command: { executable: "node", args: ["--test"], apiKey: "synthetic-secret" } };
  const safe = configuredTestRunners({ testing: { runners: [runner] } });
  assert.deepEqual(safe[0].command, { executable: "node", args: ["--test"] });
  for (const args of [
    ["--api-key", "synthetic-secret"],
    ["--access-token", "ghp_" + "a".repeat(36)],
    ["--api-key=AIza" + "B".repeat(35)],
    ["--connection", "AccountName=example;AccountKey=synthetic-private-key"],
    ["--connection", "SharedAccessKey=synthetic-private-key"],
    ["--connection", "AccessKey=synthetic-private-key"],
    ["--connection", "Pwd=synthetic-private-key"]
  ]) {
    assert.throws(() => configuredTestRunners({ testing: { runners: [
      { ...runner, command: { executable: "node", args } }
    ] } }), /cannot contain credentials/u);
  }
});

test("external guidance omits credential-bearing URLs and revision metadata", () => {
  const secret = "synthetic-guidance-secret";
  const result = resolveGuidance(tmpdir(), { guidance: {
    discoverLocalInstructions: false,
    discoverInstalledSkills: false,
    externalSkillSources: [
      { url: "https://user:" + secret + "@guide.example.test/docs", revision: "v1", approved: false },
      { url: "https://guide.example.test/docs?access_token=" + secret, revision: "v1", approved: true },
      { url: "https://guide.example.test/docs?apiKey=" + secret, revision: "v1", approved: true },
      { url: "https://guide.example.test/safe?lang=en", revision: "v1", approved: false, apiKey: secret },
      { url: "https://guide.example.test/other", revision: "token=" + secret, approved: true }
    ]
  } });
  assert.deepEqual(result.sources, [{ kind: "external-guidance",
    source: "https://guide.example.test/safe?lang=en", revision: "v1", approved: false }]);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret, "u"));
});

test("live configuration shows harmless startup switches and reports other assignments as hidden", () => {
  const view = (command) => liveConfigurationView({ applications: { frontend: { command } } });
  const command = "pwsh -NoProfile -Command \"$env:PORT='3000'; $env:BROWSER='none'; npm start\"";
  assert.equal(view(command).appCommand, command);
  assert.equal(view(command).hidden, undefined);
  for (const unsafe of ["set API_KEY=abc && npm start", "$env:PORT='3000'; $env:OTHER='x'; npm start",
    "PORT=3000abc npm start"]) {
    assert.equal(view(unsafe).appCommand, "");
    assert.deepEqual(view(unsafe).hidden, ["Application startup command"]);
  }
});

test("approved guidance cannot follow a directory junction outside the workspace", () => {
  const base = mkdtempSync(join(tmpdir(), "fixlab-guidance-"));
  try {
    const root = join(base, "repository");
    const outside = join(base, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(join(root, "AGENTS.md"), "approved");
    writeFileSync(join(outside, "instructions.md"), "outside");
    symlinkSync(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    assert.equal(readApprovedGuidanceFile(root, "AGENTS.md"), "approved");
    assert.throws(() => readApprovedGuidanceFile(root, join("linked", "instructions.md")), /escapes/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("runtime denials are recognized without treating quoted code or workflow approval as permission requests", () => {
  for (const line of [
    "  Permission denied because no interactive user response was available. Retry in an interactive session.",
    "  \u2514 Permission denied because no interactive user response was available.",
    "\u001b[31mDenied, no one to approve\u001b[0m",
    "FIXLAB_STAGE|diagnosis|blocked|Execution remains denied: Permission denied because no interactive user response was available.",
    "FIXLAB_STAGE diagnosis blocked - Execution remains denied",
    "FIXLAB_STAGE\tdiagnosis\tblocked\t-\tExecution remains denied"
  ]) {
    assert.equal(runtimePermissionDenialLine(line), true, line);
  }
  for (const line of [
    'const message = "Permission denied because no interactive user response was available.";',
    "Explain how to handle Permission denied because no interactive user response was available.",
    "FIXLAB_STAGE|pr|blocked|User approval required before creating a PR.",
    "FIXLAB_STAGE|live-test|blocked|Manual localhost confirmation is pending.",
    "FIXLAB_STAGE diagnosis passed - Execution remains denied"
  ]) {
    assert.equal(runtimePermissionDenialLine(line), false, line);
  }
  const first = newPermissionRequest();
  const second = newPermissionRequest();
  assert.notEqual(first.id, second.id);
  assert.equal(first.kind, "unclassified");
  assert.equal(first.scope, null);
  assert.equal(permissionRequest({ diagnosis: { status: "passed", message: "Execution remains denied" } }), null);
  assert.equal(permissionRequest({ diagnosis: { status: "blocked", message: "Execution remains denied" } }).scope, null);
});

test("canonical network and device targets are rejected before metadata checks during review or launch revalidation", () => {
  const requested = join(tmpdir(), "fixlab-canonical-network-target");
  const originalRealpath = fs.realpathSync;
  for (const canonical of [
    "\\\\server\\share\\team\\tools",
    "\\\\?\\UNC\\server\\share\\team\\tools",
    "\\\\.\\device\\folder",
    "//server/share/team/tools"
  ]) {
    const realpathMock = mock.method(fs, "realpathSync", (path, ...args) =>
      path === requested ? canonical : originalRealpath(path, ...args));
    const statMock = mock.method(fs, "statSync", () => {
      throw new Error("Canonical target metadata was queried before its local-path check.");
    });
    syncBuiltinESMExports();
    try {
      const context = { repository: tmpdir(), packageRoot: tmpdir() };
      assert.throws(() => reviewPermissionDirectory(requested, context), /local folders only/);
      assert.throws(() => verifyPermissionDirectory({ requested, directory: canonical }, context), /local folders only/);
      assert.equal(statMock.mock.callCount(), 0);
    } finally {
      realpathMock.mock.restore();
      statMock.mock.restore();
      syncBuiltinESMExports();
    }
  }
});

test("folder scope review rejects broad, sensitive, missing and non-directory targets", () => {
  const base = mkdtempSync(join(tmpdir(), "fixlab-permission-"));
  try {
    const repository = join(base, "repository");
    const packageRoot = join(base, "installation", "cli");
    const external = join(base, "external");
    for (const directory of [repository, packageRoot, external]) {
      mkdirSync(directory, { recursive: true });
    }
    const context = { repository, packageRoot };
    const scope = reviewPermissionDirectory(external, context);
    assert.equal(scope.directory, realpathSync(external));
    assert.equal(verifyPermissionDirectory(scope, context), realpathSync(external));
    for (const value of [
      "", ".", "../external", "*", null, ["folder"], "https://example.invalid",
      "\\\\untrusted\\share\\folder",
      `${external}\n`, parse(base).root, homedir(), base, repository,
      join(base, "installation"), join(base, "missing")
    ]) {
      assert.throws(() => reviewPermissionDirectory(value, context), undefined, String(value));
    }
    const file = join(external, "file.txt");
    writeFileSync(file, "not a folder");
    assert.throws(() => reviewPermissionDirectory(file, context), /existing folder/);
    for (const name of [".git", ".ssh", ".azure", ".aws", ".copilot", ".auth", ".edge-profile"]) {
      const sensitive = join(external, name);
      mkdirSync(sensitive);
      assert.throws(() => reviewPermissionDirectory(sensitive, context), /cannot be granted/);
    }
    assert.equal(reviewPermissionDirectory(packageRoot, context).directory, realpathSync(packageRoot));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("reviewed symlink targets are revalidated instead of silently granting a substituted directory", () => {
  const base = mkdtempSync(join(tmpdir(), "fixlab-permission-link-"));
  try {
    const repository = join(base, "repository");
    const packageRoot = join(base, "cli");
    const first = join(base, "first");
    const second = join(base, "second");
    for (const directory of [repository, packageRoot, first, second]) {
      mkdirSync(directory);
    }
    const link = join(base, "link");
    symlinkSync(first, link, "junction");
    const context = { repository, packageRoot };
    const scope = reviewPermissionDirectory(link, context);
    assert.equal(scope.directory, realpathSync(first));
    rmSync(link);
    symlinkSync(second, link, "junction");
    assert.throws(() => verifyPermissionDirectory(scope, context), /target changed/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
