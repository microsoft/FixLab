export async function launchSetupOnlyDashboard({
  port, runtime, model, packageRoot, shouldOpen = false, createServer, openBrowser, workspaceRegistry,
  log = console.log
}) {
  const dashboard = createServer({ packageRoot, runtime, model, ...(workspaceRegistry ? { workspaceRegistry } : {}) });
  let address;
  try {
    address = await dashboard.listen({ port });
    log(`FixLab setup dashboard: ${address.url}`);
    log("No repository selected. Select an existing configured repository before starting jobs.");
    log("Press Ctrl+C to stop the setup dashboard and dashboards it started.");
    if (shouldOpen) { openBrowser(address.url); }
  } catch (error) {
    try { await dashboard.close(); } catch { /* Preserve the startup error. */ }
    throw error;
  }
  let closing;
  return {
    address,
    close() {
      closing ??= Promise.resolve().then(() => dashboard.close());
      return closing;
    }
  };
}
