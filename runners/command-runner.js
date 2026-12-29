import { spawn } from "node:child_process";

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
      windowsHide: true
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`registered command timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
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
