import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { prepareSameFolderBranch } from "../dashboard/same-folder-branch.js";

const jobId = "01234567-89ab-4cde-8f01-23456789abcd";
const tip = "a".repeat(40);

function fixture(options = {}) {
  const calls = [];
  let statusCount = 0;
  let switchedBranch = "";
  const git = (args) => {
    calls.push(args);
    const command = args[0];
    if (command === "rev-parse" && args[1] === "--show-toplevel") {
      return { status: 0, stdout: process.cwd() };
    }
    if (command === "rev-parse" && args[1] === "--git-path") {
      return { status: 0, stdout: `.git/${args[2]}` };
    }
    if (command === "rev-parse" && args[1] === "HEAD^{commit}") {
      return { status: 0, stdout: tip };
    }
    if (command === "status") {
      const status = options.statuses?.[statusCount++] ?? "";
      return { status: 0, stdout: status };
    }
    if (command === "symbolic-ref") {
      if (switchedBranch) { return { status: 0, stdout: switchedBranch }; }
      return options.detached ? { status: 1, stdout: "" } :
        { status: 0, stdout: `${options.currentBranch ?? "main"}\n` };
    }
    if (command === "ls-remote" && args[1] === "--symref") {
      return { status: 0, stdout: `ref: refs/heads/${options.defaultBase ?? "main"}\tHEAD\n` };
    }
    if (command === "merge-base") { return { status: options.ancestor ?? 0, stdout: "" }; }
    if (command === "show-ref") { return { status: options.localBranch ? 0 : 1, stdout: "" }; }
    if (command === "remote") { return { status: 0, stdout: "origin\n" }; }
    if (command === "ls-tree") { return { status: 0, stdout: "" }; }
    if (command === "ls-remote" && options.pushed && args.at(-1) === `refs/heads/${options.currentBranch}`) {
      return { status: 0, stdout: `${tip}\t${args.at(-1)}\n` };
    }
    if (command === "ls-remote") {
      return { status: options.remoteFailure ? 1 : 0, stdout: options.published ? `${tip}\trefs/heads/job\n` : "" };
    }
    if (command === "switch") {
      if (!options.switchFailure) { switchedBranch = args[3]; }
      return { status: options.switchFailure ? 1 : 0, stdout: "" };
    }
    throw new Error(`Unexpected Git command: ${args.join(" ")}`);
  };
  const fetchCalls = [];
  const fetchBase = (repository, base) => {
    fetchCalls.push({ repository, base });
    if (options.fetchFailure) { throw new Error("fetch failed"); }
    return { base, tip };
  };
  const run = (overrides = {}) => prepareSameFolderBranch({
    repository: process.cwd(), jobId, resourcesRunning: false, unambiguousNewWork: true, git, fetchBase,
    exists: (path) => options.marker && path.endsWith(options.marker),
    ...overrides
  });
  return { calls, fetchCalls, run };
}

function assertBlockedWithoutSwitch(f, code, overrides) {
  assert.throws(() => f.run(overrides), (error) => error.code === code);
  assert.equal(f.calls.some((args) => args[0] === "switch"), false);
}

test("same-folder preparation creates a job branch from the selected or remote default base", () => {
  for (const selected of [true, false]) {
    const f = fixture({ currentBranch: "develop", defaultBase: "develop",
      statuses: ["?? .github/fixlab/profile.json\0", "", ""] });
    const profile = { pullRequests: { branchNaming: { userId: "dev", prefixTemplate: "users/{userId}" } } };
    const result = f.run({ baseBranch: selected ? "develop" : "", profile });
    assert.deepEqual(result, { branch: `users/dev/fixlab-${jobId}`, base: "develop", tip });
    assert.equal(f.fetchCalls[0].base, "develop");
    assert.deepEqual(f.calls.find((args) => args[0] === "switch"),
      ["switch", "--no-overwrite-ignore", "-c", result.branch, tip]);
    assert.equal(f.calls.some((args) => args[0] === "ls-remote" && args[1] === "--symref"), !selected);
  }
});

test("a blank base uses the repository's configured branch before the remote default", () => {
  const profile = { pullRequests: { defaultTargetBranch: "develop" } };
  const f = fixture({ currentBranch: "develop", defaultBase: "main", pushed: true });
  assert.equal(f.run({ profile }).base, "develop");
  assert.equal(f.fetchCalls[0].base, "develop");
  assert.equal(fixture().run({ profile }).base, "main");
});

test("same-folder preparation allows detached HEAD only when it is on the fetched base", () => {
  const f = fixture({ detached: true });
  assert.equal(f.run().branch, `fixlab/job-${jobId}`);
  assertBlockedWithoutSwitch(fixture({ detached: true, ancestor: 1 }), "FIXLAB_BRANCH_REVIEW_REQUIRED");
});

test("same-folder preparation blocks dirty work and active resources before fetching", () => {
  for (const status of [" M source.js\0", "?? credential.txt\0", "A  .github/fixlab/profile.json\0"]) {
    const f = fixture({ statuses: [status] });
    assertBlockedWithoutSwitch(f, "FIXLAB_BRANCH_UNCOMMITTED");
    assert.equal(f.fetchCalls.length, 0);
  }
  const active = fixture();
  assertBlockedWithoutSwitch(active, "FIXLAB_BRANCH_RESOURCES_RUNNING", { resourcesRunning: true });
  assert.equal(active.calls.length, 0);
  assertBlockedWithoutSwitch(fixture(), "FIXLAB_BRANCH_RESOURCES_RUNNING", { resourcesRunning: undefined });
});

test("branch verification checks the base without switching or discarding dirty work", () => {
  const f = fixture({ statuses: [" M source.js\0"] });
  assert.deepEqual(f.run({ verifyOnly: true }), { branch: `fixlab/job-${jobId}`, base: "main", tip });
  assert.equal(f.calls.some((args) => args[0] === "switch"), false);
  assert.equal(f.fetchCalls.length, 1);
  assertBlockedWithoutSwitch(fixture({ currentBranch: "existing-feature" }), "FIXLAB_BRANCH_REVIEW_REQUIRED",
    { verifyOnly: true });
});

test("same-folder preparation blocks Git operations and ambiguous existing branches", () => {
  const unreviewed = fixture();
  assertBlockedWithoutSwitch(unreviewed, "FIXLAB_BRANCH_REVIEW_REQUIRED", { unambiguousNewWork: false });
  assert.equal(unreviewed.calls.length, 0);
  const reviewed = fixture();
  assert.equal(reviewed.run({ unambiguousNewWork: false, reviewedNewBranch: true }).base, "main");
  const operation = fixture({ marker: "rebase-merge" });
  assertBlockedWithoutSwitch(operation, "FIXLAB_BRANCH_OPERATION_IN_PROGRESS");
  assert.equal(operation.fetchCalls.length, 0);
  const otherBranch = fixture({ currentBranch: "users/dev/existing-pr" });
  assertBlockedWithoutSwitch(otherBranch, "FIXLAB_BRANCH_REVIEW_REQUIRED");
  assert.equal(otherBranch.fetchCalls.length, 0);
  assertBlockedWithoutSwitch(fixture({ ancestor: 1 }), "FIXLAB_BRANCH_REVIEW_REQUIRED");
});

test("a new job can leave an earlier job branch only when its commits are safe", () => {
  const earlier = "fixlab/job-11111111-2222-4333-8444-555555555555";
  for (const options of [{ ancestor: 0 }, { ancestor: 1, pushed: true }]) {
    assert.equal(fixture({ currentBranch: earlier, ...options }).run().branch, `fixlab/job-${jobId}`);
  }
  assertBlockedWithoutSwitch(fixture({ currentBranch: earlier, ancestor: 1 }), "FIXLAB_BRANCH_REVIEW_REQUIRED");
  assertBlockedWithoutSwitch(fixture({ currentBranch: earlier, statuses: [" M source.js\0"] }),
    "FIXLAB_BRANCH_UNCOMMITTED");
});

test("a reviewed new branch can leave the exact reviewed named branch without publishing it", () => {
  const reviewedSource = { branch: "feature", tip };
  const options = { currentBranch: "feature", ancestor: 1 };
  assertBlockedWithoutSwitch(fixture(options), "FIXLAB_BRANCH_REVIEW_REQUIRED");
  assert.equal(fixture(options).run({ reviewedNewBranch: true, reviewedSource }).base, "main");
  assertBlockedWithoutSwitch(fixture(options), "FIXLAB_BRANCH_REVIEW_REQUIRED",
    { reviewedNewBranch: true, reviewedSource: { ...reviewedSource, tip: "b".repeat(40) } });
  assertBlockedWithoutSwitch(fixture({ ...options, statuses: [" M source.js\0"] }), "FIXLAB_BRANCH_UNCOMMITTED",
    { reviewedNewBranch: true, reviewedSource });
});

test("same-folder preparation never replaces local or published job branches", () => {
  assertBlockedWithoutSwitch(fixture({ localBranch: true }), "FIXLAB_BRANCH_REVIEW_REQUIRED");
  assertBlockedWithoutSwitch(fixture({ published: true }), "FIXLAB_BRANCH_REVIEW_REQUIRED");
  assertBlockedWithoutSwitch(fixture({ remoteFailure: true }), "FIXLAB_BRANCH_GIT_ERROR");
});

test("same-folder preparation stops on fetch failure or newly dirty checkout", () => {
  const unavailable = fixture({ fetchFailure: true });
  assert.throws(() => unavailable.run(), (error) => error.code === "FIXLAB_BRANCH_FETCH_FAILED");
  assert.equal(unavailable.calls.some((args) => args[0] === "switch"), false);
  assertBlockedWithoutSwitch(fixture({ statuses: ["", "?? late.txt\0"] }), "FIXLAB_BRANCH_UNCOMMITTED");
});

test("same-folder preparation reports the created branch if changes appear during the switch", () => {
  const f = fixture({ statuses: ["", "", "?? late.txt\0"] });
  assert.throws(() => f.run(), (error) => {
    assert.equal(error.code, "FIXLAB_BRANCH_UNCOMMITTED");
    assert.deepEqual(error.workspace, { branch: `fixlab/job-${jobId}`, base: "main", tip });
    return true;
  });
  assert.equal(f.calls.filter((args) => args[0] === "switch").length, 1);
});

test("same-folder preparation handles local FixLab files that the base branch now tracks", (t) => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-config-"));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args],
    { cwd: repository, encoding: "utf8" }).trim();
  const config = join(repository, ".github", "fixlab", "policy.json");
  git("init", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("commit", "--allow-empty", "-m", "start");
  const start = git("rev-parse", "HEAD");
  mkdirSync(join(repository, ".github", "fixlab"), { recursive: true });
  writeFileSync(config, "team\n");
  git("add", ".");
  git("commit", "-m", "track config");
  const baseTip = git("rev-parse", "HEAD");
  git("remote", "add", "origin", repository);
  git("switch", "--detach", start);
  mkdirSync(join(repository, ".github", "fixlab"), { recursive: true });
  const run = () => prepareSameFolderBranch({ repository, jobId, baseBranch: "main", resourcesRunning: false,
    unambiguousNewWork: true, fetchBase: () => ({ base: "main", tip: baseTip }) });

  writeFileSync(config, "mine\n");
  assert.throws(run, (error) => error.code === "FIXLAB_BRANCH_LOCAL_CONFIG" &&
    error.message.includes(".github/fixlab/policy.json"));
  assert.equal(readFileSync(config, "utf8"), "mine\n");

  writeFileSync(config, "team\n");
  assert.equal(run().tip, baseTip);
  assert.equal(git("rev-parse", "HEAD"), baseTip);
  assert.equal(readFileSync(config, "utf8"), "team\n");
});

test("switching to a base without configured tracked helpers preserves local setup files", (t) => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-leaving-config-"));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "core.autocrlf=false", ...args],
    { cwd: repository, encoding: "utf8" }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("commit", "--allow-empty", "-m", "main");
  const base = git("rev-parse", "HEAD");
  git("switch", "-c", "feature");
  const name = ".github/fixlab/browser/issue-fixture.mjs";
  const helper = join(repository, ...name.split("/"));
  mkdirSync(join(repository, ".github", "fixlab", "browser"), { recursive: true });
  writeFileSync(helper, "export const fixture = true;\n");
  const profileName = ".github/fixlab/repository-profile.json";
  const profilePath = join(repository, ...profileName.split("/"));
  const keyName = ".github/fixlab/browser/private.key";
  const keyPath = join(repository, ...keyName.split("/"));
  writeFileSync(profilePath, '{"name":"example"}\n');
  writeFileSync(keyPath, "synthetic\n");
  git("add", "-f", name, profileName, keyName);
  git("commit", "-m", "setup helper");
  const source = git("rev-parse", "HEAD");
  git("remote", "add", "origin", repository);
  const result = prepareSameFolderBranch({
    repository, jobId, baseBranch: "main", resourcesRunning: false, reviewedNewBranch: true,
    reviewedSource: { branch: "feature", tip: source },
    profile: { worktreeSetup: { files: [name.replaceAll("/", "\\"), keyName] } },
    fetchBase: () => ({ base: "main", tip: base })
  });
  assert.equal(result.tip, base);
  assert.equal(result.localSetupPreserved, true);
  assert.equal(git("rev-parse", "feature"), source);
  assert.equal(readFileSync(helper, "utf8"), "export const fixture = true;\n");
  assert.equal(readFileSync(profilePath, "utf8"), '{"name":"example"}\n');
  assert.equal(existsSync(keyPath), false);
  assert.match(git("status", "--short", "--untracked-files=all"), /\?\? \.github\/fixlab\/browser\/issue-fixture\.mjs/u);
});

test("same-folder preparation retains an uncertain switch receipt after a Git failure", () => {
  const f = fixture({ switchFailure: true });
  assert.throws(() => f.run(), (error) => {
    assert.equal(error.code, "FIXLAB_BRANCH_SWITCH_FAILED");
    assert.deepEqual(error.workspace, { branch: `fixlab/job-${jobId}`, base: "main", tip });
    return true;
  });
});
