function createBridge(vscode) {
  async function openNewDestination() {
    if (!vscode.extensions.getExtension("SAPSE.adt-vscode")) {
      await vscode.window.showErrorMessage(
        "Install and enable SAP ABAP Development Tools in VS Code first."
      );
      return;
    }
    try {
      await vscode.commands.executeCommand("adt-vscode.new.AbapDestination");
    } catch {
      await vscode.window.showErrorMessage(
        "Could not open the SAP ADT New Destination wizard. Check the SAP extension in VS Code."
      );
    }
  }

  return {
    openNewDestination,
    handleUri(uri) {
      if (uri.path === "/new-destination" && !uri.query && !uri.fragment) {
        return openNewDestination();
      }
    }
  };
}

function activate(context) {
  const vscode = require("vscode");
  const bridge = createBridge(vscode);
  context.subscriptions.push(
    vscode.window.registerUriHandler(bridge),
    vscode.commands.registerCommand(
      "fixlab.sapAdt.newDestination",
      bridge.openNewDestination
    )
  );
}

module.exports = { activate, createBridge };
