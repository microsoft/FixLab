export const EXECUTION_MODES = Object.freeze([
  "investigate",
  "impact",
  "fix",
  "generate-tests",
  "test",
  "build",
  "api",
  "browser",
  "sap-investigate",
  "evidence",
  "feature",
  "full"
]);

const capabilities = new Map();

export function registerCapability(definition) {
  if (
    !definition?.id ||
    !Array.isArray(definition.modes) ||
    typeof definition.execute !== "function"
  ) {
    throw new Error("invalid capability definition");
  }
  capabilities.set(definition.id, Object.freeze({
    ...definition,
    modes: Object.freeze([...definition.modes])
  }));
  return capabilities.get(definition.id);
}

export function getCapability(id) {
  return capabilities.get(id) ?? null;
}

export function listCapabilities() {
  return [...capabilities.values()].map((capability) => ({
    id: capability.id,
    modes: [...capability.modes]
  }));
}

export function normalizeExecutionMode(mode) {
  return EXECUTION_MODES.includes(mode) ? mode : null;
}
