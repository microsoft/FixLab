import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, unlinkSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { repositoryState } from "../bin/structured-command.js";
import { browserAuthenticationProtectedPaths, canonicalBrowserStatePath } from "./browser-targets.js";
import { safeRuntimeText } from "./runtime-requests.js";

function git(repository, args, { allowNoMatch = false } = {}) {
  const result = spawnSync("git", args, {
    cwd: repository, encoding: "utf8", windowsHide: true, timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" }
  });
  if (allowNoMatch && result.status === 1 && !result.error) { return null; }
  if (result.status !== 0 || result.error) {
    throw new Error("Git could not inspect or discard the reviewed changes.");
  }
  return result.stdout;
}

function protectedPath(file) {
  const parts = file.replaceAll("\\", "/").split("/");
  return parts.some((part, index) =>
    !part || part === "." || part === ".." ||
    /^(\.git|\.auth|\.ssh|\.azure|\.aws|\.vscode|\.copilot|\.edge-profile|\.chrome-profile|\.npmrc|\.pypirc|\.netrc|\.env(?:\..*)?)$/iu.test(part) ||
    /auth|credential|secret|password|passwd|token|cookie|storage.?state|private.?key|environment|appsettings/iu.test(part) ||
    /\.(?:pem|pfx|p12|key)$/iu.test(part) ||
    (index === 1 && parts[0].toLowerCase() === ".github" && part.toLowerCase() === "fixlab"));
}

function checkPath(root, file) {
  if (typeof file !== "string" || isAbsolute(file) || !safeRuntimeText(file, 1000) ||
      /[\u0000-\u001f\ufffd]/u.test(file) || protectedPath(file)) {
    throw new Error("Protected or unsupported files require manual handling; no changes were deleted.");
  }
  const path = resolve(root, file);
  const rel = relative(root, path);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("A changed path is outside the checkout.");
  }
  let current = root;
  for (const part of rel.split(sep)) {
    current = resolve(current, part);
    try {
      const info = lstatSync(current);
      if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()) ||
          (current === path && !info.isFile())) {
        throw new Error("Linked or unsupported files require manual handling.");
      }
      if (info.isDirectory() && lstatSync(join(current, ".git"), { throwIfNoEntry: false })) {
        throw new Error("Files in a nested Git repository require manual handling.");
      }
    } catch (error) {
      if (error.code !== "ENOENT") { throw error; }
    }
  }
  return path;
}

export function reviewDiscardWorkspace(repository, profile) {
  const root = realpathSync.native(repository);
  const authenticationPaths = browserAuthenticationProtectedPaths(profile, root);
  if (realpathSync.native(git(root, ["rev-parse", "--show-toplevel"]).trim()) !== root) {
    throw new Error("Discard requires the checkout root.");
  }
  for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge",
    "rebase-apply", "sequencer", "BISECT_LOG"]) {
    const location = git(root, ["rev-parse", "--git-path", marker]).trim();
    try {
      lstatSync(resolve(root, location));
      throw new Error("Finish the current Git operation before discarding changes.");
    } catch (error) {
      if (error.code !== "ENOENT") { throw error; }
    }
  }
  if (git(root, ["diff", "--name-only", "--diff-filter=U", "-z"]).length) {
    throw new Error("Unresolved conflicts require manual handling.");
  }
  const tracked = [...new Set([
    ...git(root, ["diff", "--name-only", "--no-renames", "-z", "--"]).split("\0"),
    ...git(root, ["diff", "--cached", "--name-only", "--no-renames", "-z", "HEAD", "--"]).split("\0")
  ].filter(Boolean))];
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    .split("\0").filter(Boolean)
    .filter((file) => !/^\.github[\\/]fixlab[\\/]/iu.test(file));
  const files = [...new Set([...tracked, ...untracked])];
  if (!files.length || files.length > 200) {
    throw new Error("There are no discardable changes, or too many files to confirm safely.");
  }
  for (const file of files) {
    const path = checkPath(root, file);
    const canonical = canonicalBrowserStatePath(path, root);
    if (authenticationPaths.some((protectedFile) => canonical === protectedFile ||
        canonical.startsWith(`${protectedFile}/`) || protectedFile.startsWith(`${canonical}/`))) {
      throw new Error("Configured authentication files require manual handling; no changes were deleted.");
    }
  }
  for (const file of tracked) {
    if (git(root, ["check-ignore", "--quiet", "--no-index", "--", file], { allowNoMatch: true }) !== null) {
      throw new Error("Ignored files require manual handling; no changes were deleted.");
    }
    const entries = git(root, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", file])
      .split("\0").filter(Boolean);
    if (entries.some((entry) => !/^(?:100644|100755) [0-9a-f]{40,64} 0\t/iu.test(entry))) {
      throw new Error("Linked files or unresolved index entries require manual handling.");
    }
    const tree = git(root, ["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", file]);
    if (tree && !/^(?:100644|100755) blob [0-9a-f]{40,64}\t/iu.test(tree)) {
      throw new Error("Linked or unsupported tracked files require manual handling.");
    }
  }
  const state = repositoryState(root);
  const index = git(root, ["ls-files", "--stage", "-z"]);
  const branch = git(root, ["branch", "--show-current"]).trim() || "(detached HEAD)";
  const fingerprint = createHash("sha256").update(JSON.stringify({ state, index, branch, files })).digest("hex");
  return { root, branch, head: state.head, files, tracked, untracked, fingerprint };
}

export function discardReviewedWorkspace({ repository, review, profile }) {
  const current = reviewDiscardWorkspace(repository, profile);
  if (!review || current.root !== review.root || current.fingerprint !== review.fingerprint) {
    throw new Error("The checkout changed after confirmation; review it again.");
  }
  const presentAtHead = [];
  const stagedAdds = [];
  for (const file of current.tracked) {
    const tree = git(current.root, ["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", file]);
    (tree ? presentAtHead : stagedAdds).push(file);
  }
  if (current.tracked.length) {
    git(current.root, ["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--", ...current.tracked]);
  }
  if (presentAtHead.length) {
    for (const file of presentAtHead) { checkPath(current.root, file); }
    git(current.root, ["--literal-pathspecs", "restore", "--source=HEAD", "--worktree", "--", ...presentAtHead]);
  }
  for (const file of [...stagedAdds, ...current.untracked]) {
    const path = checkPath(current.root, file);
    try {
      const info = lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink()) {
        throw new Error("A reviewed file changed type; inspect the checkout manually.");
      }
      unlinkSync(path);
    } catch (error) {
      if (error.code !== "ENOENT") { throw error; }
    }
  }
  return { files: current.files };
}
