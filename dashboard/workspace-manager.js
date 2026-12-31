import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const MAX_WORKSPACES = 50;

function canonicalWorkspace(path) {
  if (typeof path !== "string" || !isAbsolute(path) || path.length > 1000) {
    throw new Error("Provide an absolute repository path.");
  }
  const resolved = resolve(path);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error("Repository path does not exist or is not a directory.");
  }
  return realpathSync.native(resolved);
}

export function createWorkspaceManager({ registryPath, createDashboard }) {
  const active = new Map();
  const starting = new Map();
  let saved = [];
  let warning = null;
  let closing = false;
  if (registryPath && existsSync(registryPath)) {
    try {
      if (statSync(registryPath).size > 64 * 1024) {
        throw new Error("Workspace registry is too large.");
      }
      const data = JSON.parse(readFileSync(registryPath, "utf8"));
      if (!Array.isArray(data.workspaces)) {
        throw new Error("Workspace registry is invalid.");
      }
      saved = data.workspaces
        .filter((path) => typeof path === "string" && isAbsolute(path) && path.length <= 1000)
        .slice(0, MAX_WORKSPACES);
    } catch {
      warning = "Saved workspaces could not be read; existing registry was not overwritten.";
    }
  }

  function remember(path) {
    if (saved.includes(path)) {
      return;
    }
    if (saved.length >= MAX_WORKSPACES) {
      throw new Error("The workspace list is full.");
    }
    saved.push(path);
    if (!registryPath || warning) {
      return;
    }
    let temporaryPath = null;
    try {
      mkdirSync(dirname(registryPath), { recursive: true });
      temporaryPath = `${registryPath}.${randomUUID()}.tmp`;
      writeFileSync(temporaryPath, JSON.stringify({ version: 1, workspaces: saved }), {
        mode: 0o600,
        flag: "wx"
      });
      renameSync(temporaryPath, registryPath);
    } catch {
      warning = "Workspaces are available for this session but could not be saved.";
    } finally {
      if (temporaryPath && existsSync(temporaryPath)) {
        try {
          unlinkSync(temporaryPath);
        } catch {
          // A failed registry write must not interrupt an active workspace.
        }
      }
    }
  }

  function attach(path, dashboard) {
    const canonical = canonicalWorkspace(path);
    const existing = active.get(canonical);
    if (existing && existing !== dashboard) {
      throw new Error("This repository is already open.");
    }
    remember(canonical);
    active.set(canonical, dashboard);
    return canonical;
  }

  function list(current) {
    return {
      workspaces: saved.map((path) => {
        const dashboard = active.get(path);
        const address = dashboard?.server.address();
        return {
          path,
          name: basename(path),
          current: path === current,
          url: address && typeof address === "object"
            ? `http://127.0.0.1:${address.port}`
            : null
        };
      }),
      warning
    };
  }

  function prepareSetup(path, context) {
    const dashboard = active.get(canonicalWorkspace(path));
    if (!dashboard) {
      throw new Error("The requested workspace is not open.");
    }
    dashboard.prepareSetup(context);
  }

  async function open(path) {
    if (closing) {
      throw new Error("The workspace manager is shutting down.");
    }
    const canonical = canonicalWorkspace(path);
    const existing = active.get(canonical);
    if (existing) {
      return list(canonical).workspaces.find((item) => item.path === canonical);
    }
    if (starting.has(canonical)) {
      return starting.get(canonical);
    }
    if (active.size + starting.size >= MAX_WORKSPACES) {
      throw new Error("Too many workspaces are open.");
    }
    const promise = (async () => {
      const dashboard = createDashboard(canonical);
      try {
        await new Promise((resolveListen, reject) => {
          const onError = (error) => reject(error);
          dashboard.server.once("error", onError);
          dashboard.server.listen(0, "127.0.0.1", () => {
            dashboard.server.off("error", onError);
            resolveListen();
          });
        });
        attach(canonical, dashboard);
        return list(canonical).workspaces.find((item) => item.path === canonical);
      } catch (error) {
        await dashboard.close();
        throw error;
      }
    })();
    starting.set(canonical, promise);
    try {
      return await promise;
    } finally {
      starting.delete(canonical);
    }
  }

  async function closeAll(exclude = null) {
    closing = true;
    await Promise.allSettled(starting.values());
    await Promise.all(
      [...active.values()]
        .filter((dashboard) => dashboard !== exclude)
        .map((dashboard) => dashboard.close())
    );
    active.clear();
  }

  return { attach, list, open, prepareSetup, closeAll };
}
