import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fetchBaseBranch, validateBaseBranch } from "./branch-sync.js";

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

/**
 * Prepare only a new, unambiguous default-mode job while the executor lease is held.
 * Reviewed reuse, isolated/shared worktrees and resumed jobs have separate flows.
 * The caller must determine unambiguousNewWork internally, not trust request data.
 */
export function prepareSameFolderBranch({
  repository, jobId, baseBranch = "", profile, resourcesRunning, unambiguousNewWork, reviewedNewBranch,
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
  let base = baseBranch;
  if (!base) {
    const remoteHead = requireSuccess(git(["ls-remote", "--symref", "origin", "HEAD"]), "Remote default branch discovery");
    const match = /^ref:\s+refs\/heads\/([^\s]+)\s+HEAD$/mu.exec(remoteHead);
    if (!match) {
      throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED", "Could not identify the remote default branch; select a base branch.");
    }
    base = validateBaseBranch(match[1]);
  }
  if (currentBranch && currentBranch !== base) {
    throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED",
      "The current branch is not the selected base. Review whether to reuse the existing job or PR branch before switching.");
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
  if (ancestor.status === 1) {
    throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED",
      "Current HEAD has commits outside the fetched base. Review the existing branch or detached commit before switching.");
  }
  if (ancestor.status !== 0) {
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
  const workspace = { branch, base, tip };
  if (verifyOnly) { return workspace; }
  try {
    const switched = git(["switch", "--no-overwrite-ignore", "-c", branch, tip]);
    if (switched.status !== 0) {
      throw failure("FIXLAB_BRANCH_SWITCH_FAILED",
        "Branch switch did not complete successfully. Review the current checkout; no reset or stash was attempted.");
    }
    const actualBranch = requireSuccess(git(["symbolic-ref", "--quiet", "--short", "HEAD"]), "Job branch verification");
    const actualTip = requireSuccess(git(["rev-parse", "HEAD^{commit}"]), "Job commit verification");
    if (actualBranch !== branch || actualTip !== tip) {
      throw failure("FIXLAB_BRANCH_REVIEW_REQUIRED",
        "The checkout changed during branch preparation; review its current branch and commit.");
    }
    requireClean(git, workspace);
  } catch (error) {
    error.workspace = workspace;
    throw error;
  }
  return workspace;
}
