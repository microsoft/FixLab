export const EXECUTION_STAGES = Object.freeze([
  "intake",
  "diagnosis",
  "impact",
  "source-read",
  "change",
  "syntax",
  "activation",
  "test",
  "api",
  "browser",
  "transport",
  "review",
  "evidence",
  "pr"
]);

export function planCapabilityStages({ workspaceType = "repository", operations = [], mode = "full" }) {
  const operationSet = new Set(operations);
  const stages = ["intake", "diagnosis"];
  if (operationSet.has("impact") || mode === "impact") {
    stages.push("impact");
  }
  if (operationSet.has("read") || workspaceType !== "repository") {
    stages.push("source-read");
  }
  if (["fix", "feature", "full", "change"].includes(mode) && operationSet.has("change")) {
    stages.push("change");
  }
  if (operationSet.has("validate") || mode === "test" || mode === "build") {
    stages.push("syntax", "test");
  }
  if (operationSet.has("test") && mode === "browser") {
    stages.push("browser");
  }
  if (operationSet.has("test")) {
    stages.push("api");
  }
  if (operationSet.has("evidence")) {
    stages.push("evidence");
  }
  stages.push("review");
  return [...new Set(stages)];
}
