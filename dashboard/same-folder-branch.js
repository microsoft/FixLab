import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fetchBaseBranch, validateBaseBranch } from "./branch-sync.js";
import { setupPath } from "./repository-setup.js";

function failure(code, message, workspace) {
  const error = new Error(message);
  error.code = code;
  if (workspace) { error.workspace = workspace; }
  return error;
}

function gitFor(repository) {
  return (args) => {
    const result = spawnSync("git", args, {
      cwd: repository, encoding: "utf8", shell: false, timeout: 120000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    });
    if (result.status === null) {
      throw failure("FIXLAB_BRANCH_GIT_ERROR", `Git ${args[0]} failed or timed out; workspace preparation stopped`);
    }
    return result;
  };
}

function requireSuccess(result, action) {
  if (result.status !== 0 || typeof result.stdout !== "string") {
    throw failure("FIXLAB_BRANCH_GIT_ERROR", `${action} failed; workspace preparation stopped`);
  }
  return result.stdout.trim();
}

function pathExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") { return false; }
    throw error;
  }
}

function requireClean(git, workspace) {
  const result = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const changes = requireSuccess(result, "Git status").split("\0").filter(Boolean);
  if (changes.some((entry) => !(entry.startsWith("?? ") &&
      entry.slice(3).replaceAll("\\", "/").startsWith(".github/fixlab/")))) {
    throw failure("FIXLAB_BRANCH_UNCOMMITTED",
      "FIXLAB_BRANCH|uncommitted\nWorking folder has changes. Review an exact stash plan or handle them manually; no stash was made. Do not stash credentials or local FixLab configuration.", workspace);
  }
}

export function inspectSameFolderSource(repository, git = gitFor(repository)) {
  const current = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (current.status !== 0 && current.status !== 1) {
    throw failure("FIXLAB_BRANCH_GIT_ERROR", "Could not identify the current branch.");
  }
  const branch = current.status === 0 ? validateBaseBranch(current.stdout.trim()) : "";
  const tip = requireSuccess(git(["rev-parse", "HEAD^{commit}"]), "Current commit verification");
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(tip)) {
    throw failure("FIXLAB_BRANCH_GIT_ERROR", "Could not verify the current commit.");
  }
  return { branch, tip };
}

function setupFilesLeavingBranch(git, root, profile, tip) {
  const files = profile?.worktreeSetup?.files ?? [];
  if (!Array.isArray(files) || files.length > 100) {
    throw failure("FIXLAB_BRANCH_CONFIGURATION", "Review the configured setup file list.");
  }
  const saved = [];
  let total = 0;
  const names = [".github/fixlab/repository-profile.json", ...files]
    .map((name) => typeof name === "string" ? name.replaceAll("\\", "/") : name);
  for (const name of new Set(names)) {
    if (typeof name !== "string" || !/^\.github\/fixlab\/[^\\]+$/u.test(name) ||
        /(?:^|\/)(?:\.git|node_modules|\.auth|\.edge-profile|\.npmrc|\.env(?:\.[^/]*)?)(?:\/|$)|\.(?:pem|key|pfx|p12)$/iu.test(name)) {
      continue;
    }
    const path = setupPath(root, name);
    const tree = (ref) => requireSuccess(git(["ls-tree", "-z", ref, "--", name]), "Setup file verification");
    const source = tree("HEAD");
    if (!source || tree(tip)) { continue; }
    const match = /^100(?:644|755) blob ([0-9a-f]{40,64})\t([^\0]+)\0?$/iu.exec(source);
    if (!match || match[2] !== name) {
      throw failure("FIXLAB_BRANCH_CONFIGURATION", "Configured setup files must be regular tracked files.");
    }
    const info = lstatSync(path);
    total += info.size;
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 1024 * 1024 || total > 16 * 1024 * 1024 ||
        requireSuccess(git(["hash-object", `--path=${name}`, "--", name]), "Setup file comparison") !== match[1]) {
      throw failure("FIXLAB_BRANCH_CONFIGURATION", "A configured setup file changed or is unsafe; review it before switching.");
    }
    saved.push({ name, content: readFileSync(path) });
  }
  return saved;
}

function restoreSetupFiles(root, files) {
  for (const { name, content } of files) {
    let path = setupPath(root, name);
    mkdirSync(dirname(path), { recursive: true });
    path = setupPath(root, name);
    writeFileSync(path, content, { flag: "wx" });
  }
}

// Local copies of FixLab files that the base branch now tracks make Git refuse the switch.
function localConfigCopies(git, root, tip, workspaceExists) {
  const list = (args) => requireSuccess(git(args), "FixLab configuration check").split("\0").filter(Boolean);
  const incoming = list(["ls-tree", "-r", "-z", tip, "--", ".github/fixlab"]).map((entry) => {
    const [details, path] = entry.split("\t");
    return { path, hash: details.split(" ")[2] };
  });
  if (!incoming.length) { return []; }
  const indexed = new Set(list(["ls-files", "-z", "--", ".github/fixlab"]));
  const copies = incoming.filter(({ path }) => !indexed.has(path) && workspaceExists(resolve(root, path)));
  const differing = copies.filter(({ path, hash }) =>
    requireSuccess(git(["hash-object", `--path=${path}`, "--", path]), "FixLab configuration comparison") !== hash);
  if (differing.length) {
    throw failure("FIXLAB_BRANCH_LOCAL_CONFIG",
      `Your local FixLab files differ from the versions on the base branch: ${differing.map(({ path }) => path).join(", ")}. ` +
      "Nothing was changed. Commit them, or move your copies elsewhere and update the checkout to the base branch, then start the job again.");
  }
  return copies.map(({ path }) => path);
}

// Identical copies are moved into Git metadata so the switch can restore them as tracked files.
function setAside(git, root, jobId, paths) {
  const backup = resolve(root, requireSuccess(
    git(["rev-parse", "--git-path", `fixlab/config-backup-${jobId}`]), "FixLab backup location"));
  const moved = [];
  const restore = () => {
    for (const [from, to] of moved) {
      if (!pathExists(from)) { renameSync(to, from); }
    }
  };
  try {
    for (const path of paths) {
      const from = resolve(root, path);
      const to = resolve(backup, path);
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
      moved.push([from, to]);
    }
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}

function branchForJob(profile, jobId) {
  const naming = profile?.pullRequests?.branchNaming;
  if (!naming) { return `fixlab/job-${jobId}`; }
  if (typeof naming.userId !== "string" || !/^[A-Za-z0-9._-]+$/u.test(naming.userId) ||
      typeof naming.prefixTemplate !== "string" || !naming.prefixTemplate.includes("{userId}")) {
    throw failure("FIXLAB_BRANCH_CONFIGURATION", "Review pullRequests.branchNaming before preparing the job branch.");
  }
  const prefix = validateBaseBranch(naming.prefixTemplate.replaceAll("{userId}", naming.userId));
  return `${prefix}/fixlab-${jobId}`;
}

// The base to use when none is selected; empty means origin's default branch.
export function configuredBaseBranch(profile, repository, git = gitFor(repository)) {
  const branch = profile?.worktreeSetup?.baseBranch ?? profile?.pullRequests?.defaultTargetBranch;
  if (!branch) { return ""; }
  const ref = `refs/heads/${validateBaseBranch(branch)}`;
  const published = requireSuccess(git(["ls-remote", "--heads", "--", "origin", ref]), "Configured base branch check");
  return published.split(/\r?\n/u).some((line) => line.split("\t")[1] === ref) ? branch : "";
}

// A branch FixLab created for an earlier job, which a finished job leaves checked out.
function isJobBranch(profile, branch) {
  const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.exec(branch)?.[0];
  return Boolean(id) && branch === branchForJob(profile, id);
}

function isPushed(git, branch) {
  const head = requireSuccess(git(["rev-parse", "HEAD^{commit}"]), "Job commit verification");
  const published = requireSuccess(git(["ls-remote", "--heads", "--", "origin", `refs/heads/${branch}`]),
    "Published branch check");
  return published.split(/\s/u)[0] === head;
}

/**
 * Prepare only a new, unambiguous default-mode job while the executor lease is held.
 * Reviewed reuse, isolated/shared worktrees and resumed jobs have separate flows.
 * The caller must determine unambiguousNewWork internally, not trust request data.
 */
export function prepareSameFolderBranch({
  repository, jobId, baseBranch = "", profile, resourcesRunning, unambiguousNewWork, reviewedNewBranch,
  reviewedSource,
  verifyOnly = false,
  git = gitFor(repository), fetchBase = fetchBaseBranch, exists = pathExists
}) {
  if (typeof repository !== "string" || !isAbsolute(repository) ||
      typeof jobId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(jobId)) {
    throw failure("FIXLAB_BRANCH_CONFIGURATION", "A checkout root and valid job ID are required.");
  }
  if (baseBranch) { validateBaseBranch(baseBranch); }
  const branch = branchForJob(profile, jobId);
  if (unambiguousNewWork !== true && reviewedNewBranch !== true) {
    throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED",
      "The branch intent is ambiguous. Review whether to create a new branch or reuse an existing job or PR branch before switching.");
  }
  if (resourcesRunning !== false) {
    throw failure("FIXLAB_BRANCH_RESOURCES_RUNNING",
      "Stop or release the active local testing or authentication resources before reviewing a branch switch.");
  }

  const root = realpathSync.native(repository);
  const top = requireSuccess(git(["rev-parse", "--show-toplevel"]), "Git repository verification");
  if (root !== realpathSync.native(top)) {
    throw failure("FIXLAB_BRANCH_CONFIGURATION", "Same-folder branch preparation requires the Git checkout root.");
  }
  for (const marker of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD",
    "REVERT_HEAD", "BISECT_LOG", "sequencer"]) {
    const markerPath = requireSuccess(git(["rev-parse", "--git-path", marker]), "Git operation check");
    if (!markerPath || exists(resolve(root, markerPath))) {
      throw failure("FIXLAB_BRANCH_OPERATION_IN_PROGRESS",
        "A Git operation is in progress; complete or resolve it before preparing this job.");
    }
  }
  if (!verifyOnly) { requireClean(git); }
  const current = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (current.status !== 0 && current.status !== 1) {
    throw failure("FIXLAB_BRANCH_GIT_ERROR", "Could not identify the current branch; workspace preparation stopped.");
  }
  const currentBranch = current.status === 0 ? current.stdout.trim() : "";
  const sourceTip = requireSuccess(git(["rev-parse", "HEAD^{commit}"]), "Current commit verification");
  const sourceApproved = reviewedNewBranch === true && reviewedSource &&
    currentBranch && reviewedSource.branch === currentBranch &&
    sourceTip === reviewedSource.tip;
  if (reviewedSource && !sourceApproved && !(currentBranch === "" && reviewedSource.branch === "" &&
      sourceTip === reviewedSource.tip)) {
    throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED", "The checkout changed since branch review. Review a new plan.");
  }
  let base = baseBranch || configuredBaseBranch(profile, repository, git);
  if (!base) {
    const remoteHead = requireSuccess(git(["ls-remote", "--symref", "origin", "HEAD"]), "Remote default branch discovery");
    const match = /^ref:\s+refs\/heads\/([^\s]+)\s+HEAD$/mu.exec(remoteHead);
    if (!match) {
      throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED", "Could not identify the remote default branch; select a base branch.");
    }
    base = validateBaseBranch(match[1]);
  }
  // The new branch starts at the fetched base, so leaving an earlier job branch keeps its commits.
  const leftJobBranch = currentBranch !== base && isJobBranch(profile, currentBranch);
  if (currentBranch && currentBranch !== base && !leftJobBranch && !sourceApproved) {
    throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED",
      `The current branch '${currentBranch}' is not the selected base '${base}'. Review whether to reuse the existing job or PR branch before switching.`);
  }
  let fetched;
  try {
    fetched = fetchBase(repository, base);
  } catch {
    throw failure("FIXLAB_BRANCH_FETCH_FAILED",
      `Could not fetch the selected base '${base}' from origin; review access and retry without changing the checkout.`);
  }
  if (fetched.base !== base || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(fetched.tip)) {
    throw failure("FIXLAB_BRANCH_GIT_ERROR", "Fetched base did not resolve to the selected branch and a commit.");
  }
  const { tip } = fetched;
  const ancestor = git(["merge-base", "--is-ancestor", "HEAD", tip]);
  if (ancestor.status === 1 && !sourceApproved && !(leftJobBranch && isPushed(git, currentBranch))) {
    throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED",
      "Current HEAD has commits outside the fetched base. Review the existing branch or detached commit before switching.");
  }
  if (ancestor.status !== 0 && ancestor.status !== 1) {
    throw failure("FIXLAB_BRANCH_GIT_ERROR", "Could not verify base ancestry; workspace preparation stopped.");
  }
  const local = git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (local.status === 0) {
    throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED", "The job branch already exists; review it instead of replacing it.");
  }
  if (local.status !== 1) {
    throw failure("FIXLAB_BRANCH_GIT_ERROR", "Could not check for an existing job branch.");
  }
  const remotes = requireSuccess(git(["remote"]), "Git remote discovery").split(/\r?\n/u).filter(Boolean);
  for (const remote of remotes) {
    const published = requireSuccess(git(["ls-remote", "--heads", "--", remote, `refs/heads/${branch}`]),
      "Published branch check");
    if (published) {
      throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED", "The job branch is already published; review it instead of replacing it.");
    }
  }
  if (!verifyOnly) { requireClean(git); }
  const currentSource = inspectSameFolderSource(repository, git);
  if (currentSource.branch !== currentBranch || currentSource.tip !== sourceTip) {
    throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED", "The checkout changed during branch preparation. Review it again.");
  }
  const workspace = { branch, base, tip };
  const copies = localConfigCopies(git, root, tip, exists);
  const setupFiles = setupFilesLeavingBranch(git, root, profile, tip);
  if (setupFiles.length) { workspace.localSetupPreserved = true; }
  if (verifyOnly) { return workspace; }
  const restore = copies.length ? setAside(git, root, jobId, copies) : null;
  try {
    const switched = git(["switch", "--no-overwrite-ignore", "-c", branch, tip]);
    if (switched.status !== 0) {
      restore?.();
      throw failure("FIXLAB_BRANCH_SWITCH_FAILED",
        "Branch switch did not complete successfully. Review the current checkout; no reset or stash was attempted.");
    }
    const actualBranch = requireSuccess(git(["symbolic-ref", "--quiet", "--short", "HEAD"]), "Job branch verification");
    const actualTip = requireSuccess(git(["rev-parse", "HEAD^{commit}"]), "Job commit verification");
    if (actualBranch !== branch || actualTip !== tip) {
      throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED",
        "The checkout changed during branch preparation; review its current branch and commit.");
    }
    restoreSetupFiles(root, setupFiles);
    requireClean(git, workspace);
  } catch (error) {
    error.workspace = workspace;
    throw error;
  }
  return workspace;
}
