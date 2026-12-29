const providers = new Map();

export function registerProvider(provider) {
  if (
    !provider?.id ||
    typeof provider.discover !== "function" ||
    !Array.isArray(provider.operations)
  ) {
    throw new Error("invalid execution provider definition");
  }
  providers.set(provider.id, Object.freeze({
    ...provider,
    operations: Object.freeze([...provider.operations])
  }));
  return providers.get(provider.id);
}

export function getProvider(id) {
  return providers.get(id) ?? null;
}

export function listProviders() {
  return [...providers.values()].map((provider) => ({
    id: provider.id,
    type: provider.type,
    operations: [...provider.operations]
  }));
}
