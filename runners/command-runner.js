import { spawn, spawnSync } from "node:child_process";

// POSIX children lead their own process group, so the whole tree can be signalled.
function stopTree(child) {
  if (!Number.isInteger(child.pid)) { return; }
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") { throw error; }
  }
}

export function runRegisteredCommand({
  executable,
  args = [],
  cwd,
  timeoutMs = 15 * 60 * 1000,
  env = process.env
}) {
  if (typeof executable !== "string" || !executable.trim()) {
    throw new Error("registered executable is required");
  }
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
    throw new Error("registered arguments must be strings");
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32"
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let unconfirmed;
    const timeoutError = `registered command timed out after ${timeoutMs}ms`;
    const timer = setTimeout(() => {
      timedOut = true;
      unconfirmed = setTimeout(() => {
        reject(new Error(`${timeoutError}; its process tree could not be confirmed stopped`));
      }, 10_000);
      stopTree(child);
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      clearTimeout(unconfirmed);
      if (timedOut) {
        reject(new Error(timeoutError));
        return;
      }
      resolve({
        status: code === 0 ? "passed" : "failed",
        code,
        signal,
        stdout,
        stderr
      });
    });
  });
}
