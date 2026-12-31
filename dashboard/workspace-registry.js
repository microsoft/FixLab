import { randomUUID } from "node:crypto";
import {
  closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { safeModelText } from "./model-preferences.js";
import { inspectRepositorySettings, localRepository } from "./repository-settings.js";

const MAX_WORKSPACES = 50;
const MAX_REGISTRY_BYTES = 64 * 1024;
const key = (path) => process.platform === "win32" ? path.toLowerCase() : path;

export function safeWorkspaceText(value) {
  return safeModelText(value, 2048) && !/[\u0000-\u001f\u007f]/u.test(value) &&
    !/(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16})/u.test(value);
}

export function safeWorkspacePath(value) {
  return typeof value === "string" && isAbsolute(value) && safeWorkspaceText(value) &&
    !/(?:^|[\\/])(?:\.auth|\.ssh|\.aws|\.azure|\.env(?:\.[^\\/]*)?|credentials(?:\.[^\\/]*)?)(?:[\\/]|$)/iu.test(value);
}

function reviewedRepository(value) {
  if (!safeWorkspacePath(value)) {
    throw new Error("Workspace path is invalid or sensitive.");
  }
  const root = localRepository(value);
  if (!safeWorkspacePath(root) || !inspectRepositorySettings(root).exists) {
    throw new Error("Workspace requires existing reviewed repository settings.");
  }
  return root;
}

function readRegistry(path) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) { return []; }
  const directory = lstatSync(dirname(path));
  if (directory.isSymbolicLink() || !directory.isDirectory() ||
      file.isSymbolicLink() || !file.isFile() || file.size > MAX_REGISTRY_BYTES) {
    throw new Error("Workspace registry must be a bounded regular file.");
  }
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (!data || !Array.isArray(data.workspaces) || data.workspaces.length > MAX_WORKSPACES ||
      data.workspaces.some((value) => typeof value !== "string")) {
    throw new Error("Workspace registry is invalid.");
  }
  return data.workspaces;
}

export function workspaceRegistryStore(directory = join(homedir(), ".fixlab")) {
  const legacyPath = join(directory, "workspaces.json");
  const path = join(directory, "reviewed-workspaces-v2.json");
  return {
    readLegacy: () => readRegistry(legacyPath),
    readSaved: () => readRegistry(path),
    updateSaved(update) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const directoryInfo = lstatSync(directory);
      if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
        throw new Error("Workspace registry directory is not a regular directory.");
      }
      const lockPath = `${path}.lock`;
      const lock = openSync(lockPath, "wx", 0o600);
      const lockInfo = fstatSync(lock);
      let candidate;
      try {
        const values = update(readRegistry(path));
        if (!values) { return; }
        candidate = `${path}.${randomUUID()}.tmp`;
        writeFileSync(candidate, JSON.stringify({ version: 1, workspaces: values }), { flag: "wx", mode: 0o600 });
        renameSync(candidate, path);
        candidate = null;
      } finally {
        closeSync(lock);
        if (candidate && existsSync(candidate)) { unlinkSync(candidate); }
        const current = lstatSync(lockPath, { throwIfNoEntry: false });
        if (current && !current.isSymbolicLink() && current.dev === lockInfo.dev && current.ino === lockInfo.ino) {
          unlinkSync(lockPath);
        }
      }
    }
  };
}

export function createWorkspaceRegistry({ store = workspaceRegistryStore(), validate = reviewedRepository } = {}) {
  let writeWarning = false;
  const valid = (value) => {
    try {
      if (!safeWorkspacePath(value)) { return null; }
      const root = validate(value);
      return safeWorkspacePath(root) ? root : null;
    } catch { return null; }
  };
  return {
    list() {
      let incomplete = writeWarning;
      const seen = new Set();
      const workspaces = [];
      for (const read of [store.readSaved, store.readLegacy]) {
        let paths;
        try { paths = read(); } catch { incomplete = true; continue; }
        for (const value of paths) {
          const root = valid(value);
          if (!root) { incomplete = true; continue; }
          if (!seen.has(key(root)) && workspaces.length < MAX_WORKSPACES) {
            seen.add(key(root));
            workspaces.push(root);
          }
        }
      }
      return { workspaces, warning: incomplete
        ? "Some saved workspaces are unavailable, unsafe, or could not be saved; they were not opened." : null };
    },
    remember(value) {
      const root = valid(value);
      if (!root) { writeWarning = true; return false; }
      try {
        store.updateSaved((paths) => {
          if (paths.some((entry) => key(entry) === key(root))) { return null; }
          if (paths.length >= MAX_WORKSPACES) { throw new Error("Workspace registry is full."); }
          return [...paths, root];
        });
        return true;
      } catch {
        writeWarning = true;
        return false;
      }
    }
  };
}
