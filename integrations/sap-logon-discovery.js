import { execFile } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const script = fileURLToPath(new URL("./read-sap-logon.ps1", import.meta.url));

export async function discoverSapLogonSystems({
  appData = process.env.APPDATA,
  platform = process.platform
} = {}) {
  if (platform !== "win32" || !appData || !process.env.SystemRoot) {
    return {
      systems: [],
      warning: "SAP Logon discovery is available for standard Windows installations."
    };
  }
  const powershell = join(
    process.env.SystemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  try {
    const { stdout } = await execFileAsync(
      powershell,
      ["-NoProfile", "-NonInteractive", "-File", script],
      {
        env: { ...process.env, APPDATA: appData },
        timeout: 10000,
        maxBuffer: 512 * 1024,
        windowsHide: true
      }
    );
    const result = JSON.parse(stdout);
    if (!Array.isArray(result.systems)) {
      throw new Error("Invalid landscape response");
    }
    return {
      systems: result.systems.filter((name) =>
        typeof name === "string" && name.length > 0 && name.length <= 200
      ),
      warning: typeof result.warning === "string" ? result.warning : ""
    };
  } catch {
    return {
      systems: [],
      warning: "Could not read the SAP Logon landscape. Check its availability and try again."
    };
  }
}
