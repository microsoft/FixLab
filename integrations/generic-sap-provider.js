const operations = [
  "discover",
  "readiness",
  "read",
  "impact",
  "change",
  "validate",
  "test",
  "cancel",
  "evidence"
];

export function createGenericSapProvider({
  id = "sap-provider",
  discoverTools
}) {
  if (typeof discoverTools !== "function") {
    throw new Error("SAP provider requires an exposed-tool discovery function");
  }
  return {
    id,
    type: "connected-system",
    technology: "sap",
    operations,
    async discover(context) {
      const tools = await discoverTools(context);
      if (!Array.isArray(tools)) {
        throw new Error("SAP provider tool discovery must return an array");
      }
      return tools.map((tool) => ({
        name: typeof tool?.name === "string" ? tool.name : "",
        operations: Array.isArray(tool?.operations)
          ? tool.operations.filter((operation) => operations.includes(operation))
          : []
      })).filter((tool) => tool.name && tool.operations.length > 0);
    },
    async readiness(context) {
      const tools = await this.discover(context);
      return {
        status: tools.length > 0 ? "ready" : "blocked",
        tools,
        limitations: tools.length > 0
          ? []
          : ["No approved connected-system operations were exposed by the provider."]
      };
    }
  };
}
