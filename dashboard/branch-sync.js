import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function branchSyncInstructions(baseBranch = "", resume = false) {
  const executable = JSON.stringify(process.execPath);
  const script = JSON.stringify(fileURLToPath(new URL("../bin/fixlab.js", import.meta.url)));
  const selection = baseBranch ? ` --base-branch ${validateBaseBranch(baseBranch)}` : "";
  const command = `${executable} ${script} sync-base`;
  return resume
    ? `Before new implementation or updating the existing PR, first check whether a rebase is already in progress. If so, help resolve conflicts and continue that rebase instead of starting another. Otherwise run ${command} <absolute-job-repository-path>${selection}. This fetches the base and rebases an unpublished job branch onto it. If the branch is published and needs synchronization, do not rewrite it: explain the blocker and offer a non-rewriting merge plan. If there are uncommitted changes, emit the literal line FIXLAB_BRANCH|uncommitted and offer a choice of reviewing a stash plan or handling the changes manually. Never stash without explicit approval of the exact plan. When asked for a plan, present it and wait for approval rather than performing it. Preserve the same job and resume once resolved. Never reset, force-push, or overwrite work; do not stash credentials or local FixLab configuration. If synchronization changes the source, reassess and rerun affected validation.`
    : `Before creating a new working branch, inspect Git status and run ${command} <absolute-repository-path>${selection} --fetch-only. In the same working folder, create the job branch directly from the returned commit, not from an existing user's branch. Preserve local untracked .github/fixlab configuration and stop if Git reports it would be overwritten. If continuing an existing job or PR branch instead, run ${command} <absolute-job-repository-path>${selection} to fetch the base and sync that branch. If the branch is published and needs synchronization, do not rewrite it: explain the blocker and offer a non-rewriting merge plan. For other uncommitted changes, emit the literal line FIXLAB_BRANCH|uncommitted and offer a choice of reviewing a stash plan or handling the changes manually. Never stash without explicit approval of the exact plan. For conflicts, explain the files needing resolution and offer to continue the rebase after resolution. Preserve the same job and resume once resolved. If the base cannot be fetched or the correct branch cannot be identified, report the exact action needed. Never reset, force-push, or overwrite work; do not stash credentials or local FixLab configuration. Reuse the existing local FixLab configuration; do not copy credentials or browser state.`;
}

export function validateBaseBranch(value) {
  if (typeof value !== "string" || value.length > 200 ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(value) ||
      value.includes("..") || value.includes("//") || value.endsWith("/") ||
      value.endsWith(".") || value.split("/").some((part) =>
        part.startsWith(".") || part.endsWith(".lock"))) {
    throw new Error("base branch must be a valid branch name such as main or develop");
  }
  return value;
}

function gitFor(repository) {
  return (args, { allowFailure = false } = {}) => {
    const result = spawnSync("git", args, {
      cwd: repository, encoding: "utf8", shell: false, timeout: 120000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    });
    if (result.status !== 0 && !allowFailure) {
      throw new Error(`Git ${args[0]} failed${result.status === null ? " or timed out" : ""}; sync stopped`);
    }
    return result;
  };
}

export function fetchBaseBranch(repository, selectedBase = "") {
  const git = gitFor(repository);
  let base = selectedBase ? validateBaseBranch(selectedBase) : "";
  if (!base) {
    const remoteHead = git(["ls-remote", "--symref", "origin", "HEAD"]).stdout;
    const match = /^ref:\s+refs\/heads\/([^\s]+)\s+HEAD$/mu.exec(remoteHead);
    if (!match) {
      throw new Error("could not identify the remote default branch; specify a base branch");
    }
    base = validateBaseBranch(match[1]);
  }
  git(["fetch", "--no-tags", "--no-recurse-submodules", "origin",
    `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  const tip = git(["rev-parse", `refs/remotes/origin/${base}^{commit}`]).stdout.trim();
  return { base, tip };
}

export function syncExistingBranch(repository, selectedBase = "") {
  const git = gitFor(repository);
  const workingBranch = git(["symbolic-ref", "--quiet", "--short", "HEAD"]).stdout.trim();
  const changes = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]).stdout
    .split("\0").filter(Boolean);
  if (changes.some((entry) => !(entry.startsWith("?? ") &&
      entry.slice(3).replaceAll("\\", "/").startsWith(".github/fixlab/")))) {
    throw new Error("working tree is not clean; commit the changes or approve a stash, then retry sync");
  }
  const { base, tip } = fetchBaseBranch(repository, selectedBase);
  if (workingBranch === base) {
    throw new Error("refusing to rebase the base onto itself; select a working branch");
  }
  const ancestor = git(["merge-base", "--is-ancestor", tip, "HEAD"], { allowFailure: true });
  if (ancestor.status === 0) { return { base, tip, workingBranch }; }
  if (ancestor.status !== 1) { throw new Error("could not check base ancestry; sync stopped"); }
  const upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], { allowFailure: true });
  if (upstream.status === 0) {
    throw new Error("published or tracked branch needs sync; do not rebase it. Review a non-rewriting merge plan");
  }
  const remotes = git(["remote"]).stdout.trim().split(/\r?\n/u).filter(Boolean);
  for (const remote of remotes) {
    const published = git(["ls-remote", "--heads", remote, `refs/heads/${workingBranch}`]);
    if (published.stdout.trim()) {
      throw new Error("published branch needs sync; do not rebase it. Review a non-rewriting merge plan");
    }
  }
  const rebase = git([
    "-c", "rebase.autoStash=false", "-c", "rebase.updateRefs=false",
    "rebase", "--no-autosquash", "--rebase-merges", tip
  ], { allowFailure: true });
  if (rebase.status !== 0) {
    throw new Error("base rebase did not complete; resolve conflicts and continue the rebase, then resume the job");
  }
  return { base, tip, workingBranch };
}
