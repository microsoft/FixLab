export function normalizeRegressionScenario(value) {
  if (!value || typeof value !== "object") {
    throw new Error("regression scenario must be an object");
  }
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) {
    throw new Error("regression scenario id is required");
  }
  return {
    id,
    components: Array.isArray(value.components)
      ? [...new Set(value.components.filter((item) => typeof item === "string"))]
      : [],
    type: typeof value.type === "string" ? value.type : "generated",
    source: typeof value.source === "string" ? value.source : "unknown",
    assertions: Array.isArray(value.assertions)
      ? value.assertions.filter((item) => typeof item === "string")
      : []
  };
}

export function planRegression({ changedComponents = [], scenarios = [] }) {
  const normalized = scenarios.map(normalizeRegressionScenario);
  const matched = normalized.filter((scenario) =>
    scenario.components.length === 0 ||
    scenario.components.some((component) => changedComponents.includes(component))
  );
  return {
    changedComponents: [...new Set(changedComponents)],
    scenarios: matched,
    limitations:
      matched.length === 0
        ? ["No verified regression scenarios matched the changed components."]
        : []
  };
}
