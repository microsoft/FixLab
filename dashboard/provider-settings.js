import { safeModelText } from "./model-preferences.js";

const contextFields = Object.freeze(["system", "client", "package", "transport", "objectRef"]);
const opaqueReference = /^[A-Za-z0-9_$\/][A-Za-z0-9 _$\/.:-]*$/u;
const credentialWord = /\b(?:password|passwd|passphrase|credential|secret|token|cookie|authorization|api[_-]?key)\b/iu;

export const PROVIDER_SETTING_FIELDS = Object.freeze([
  { key: "sapProviderEnabled", label: "Configure SAP connection metadata for this repository? This grants no provider access.", type: "boolean", optional: true },
  { key: "sapConnectionRef", label: "Optional approved connection reference; never enter credentials.", type: "text", when: "sapProviderEnabled", optional: true },
  { key: "sapSystem", label: "Optional SAP system reference; never enter credentials.", type: "text", when: "sapProviderEnabled", optional: true },
  { key: "sapClient", label: "Optional SAP client.", type: "text", when: "sapProviderEnabled", optional: true },
  { key: "sapPackage", label: "Optional SAP package.", type: "text", when: "sapProviderEnabled", optional: true },
  { key: "sapTransport", label: "Optional SAP transport reference.", type: "text", when: "sapProviderEnabled", optional: true },
  { key: "sapObjectRef", label: "Optional SAP object reference.", type: "text", when: "sapProviderEnabled", optional: true }
]);

const settingNames = Object.freeze({
  sapSystem: "system",
  sapClient: "client",
  sapPackage: "package",
  sapTransport: "transport",
  sapObjectRef: "objectRef"
});

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) { return false; }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function normalizedReference(value) {
  if (typeof value !== "string" || value.length > 120) {
    throw new Error("Connected-system metadata must use short, non-secret references.");
  }
  const result = value.trim();
  if (result && (!opaqueReference.test(result) || result.includes("://") ||
      !safeModelText(result, 120) || credentialWord.test(result))) {
    throw new Error("Connected-system metadata must use short, non-secret references.");
  }
  return result;
}

export function normalizeConnectionRef(value = "") {
  return normalizedReference(value);
}

export function normalizeSapContext(input = {}) {
  if (!isPlainObject(input) || Object.keys(input).some((key) => !contextFields.includes(key))) {
    throw new Error("Connected-system context contains unsupported fields.");
  }
  return Object.fromEntries(contextFields.map((field) => [
    field, normalizedReference(Object.hasOwn(input, field) ? input[field] : "")
  ]));
}

function providerFields(provider) {
  if (provider === undefined || provider === null) {
    return { connectionRef: "", ...normalizeSapContext() };
  }
  if (!isPlainObject(provider)) {
    throw new Error("Existing provider metadata requires manual review.");
  }
  let serialized;
  try { serialized = JSON.stringify(provider); } catch { throw new Error("Existing provider metadata requires manual review."); }
  if (!safeModelText(serialized, 8192)) {
    throw new Error("Existing provider metadata requires manual review.");
  }
  const context = Object.fromEntries(contextFields.map((key) => [
    key, Object.hasOwn(provider, key) ? provider[key] : ""
  ]));
  return {
    connectionRef: normalizeConnectionRef(Object.hasOwn(provider, "connectionRef") ? provider.connectionRef : ""),
    ...normalizeSapContext(context)
  };
}

export function inspectProviderSettings(profile) {
  const provider = providerFields(profile?.provider);
  return {
    sapProviderEnabled: profile?.sapDevelopmentEnabled === true,
    sapConnectionRef: provider.connectionRef,
    ...Object.fromEntries(Object.entries(settingNames).map(([field, key]) => [field, provider[key]]))
  };
}

export function applyProviderSettings(profile, values) {
  if (!isPlainObject(profile) || !isPlainObject(values)) {
    throw new Error("Invalid connected-system settings.");
  }
  if (Object.hasOwn(values, "sapConnectionRef")) {
    normalizeConnectionRef(values.sapConnectionRef);
  }
  normalizeSapContext(Object.fromEntries(Object.entries(settingNames)
    .filter(([field]) => Object.hasOwn(values, field))
    .map(([field, key]) => [key, values[field]])));
  if (!Object.hasOwn(values, "sapProviderEnabled")) { return profile; }
  if (typeof values.sapProviderEnabled !== "boolean") {
    throw new Error("Connected-system selection must be a boolean.");
  }
  const previous = inspectProviderSettings(profile);
  if (!values.sapProviderEnabled) {
    return previous.sapProviderEnabled ? { ...profile, sapDevelopmentEnabled: false } : profile;
  }
  if (previous.sapProviderEnabled &&
      PROVIDER_SETTING_FIELDS.slice(1).every(({ key }) =>
        !Object.hasOwn(values, key) || values[key] === previous[key])) {
    return profile;
  }
  const requested = {
    connectionRef: Object.hasOwn(values, "sapConnectionRef") ? values.sapConnectionRef : previous.sapConnectionRef,
    ...Object.fromEntries(Object.entries(settingNames).map(([field, key]) => [
      key, Object.hasOwn(values, field) ? values[field] : previous[field]
    ]))
  };
  const connectionRef = normalizeConnectionRef(requested.connectionRef);
  const context = normalizeSapContext(Object.fromEntries(contextFields.map((key) => [key, requested[key]])));
  if (!connectionRef && !context.system) {
    throw new Error("Choose a non-secret connection or system reference before enabling SAP metadata.");
  }
  if (profile.provider && profile.provider.type !== "approved-connection") {
    throw new Error("Existing provider type must be reviewed separately before changing SAP metadata.");
  }
  if (profile.workspaceType !== undefined &&
      !["repository", "hybrid", "connected-system"].includes(profile.workspaceType)) {
    throw new Error("Existing workspace type must be reviewed separately.");
  }
  const provider = { ...(profile.provider ?? {}), type: "approved-connection", connectionRef, ...context };
  return {
    ...profile,
    workspaceType: profile.workspaceType ?? "repository",
    sapDevelopmentEnabled: true,
    provider
  };
}

export function publicProviderMetadata(provider) {
  if (provider === undefined || provider === null) { return null; }
  try {
    if (!isPlainObject(provider) || typeof provider.type !== "string") { return null; }
    const type = normalizedReference(provider.type);
    if (!type) { return null; }
    const { connectionRef } = providerFields(provider);
    return { type, connectionRef, configured: true };
  } catch {
    return null;
  }
}

export function providerSapContext(provider) {
  try {
    const context = providerFields(provider);
    delete context.connectionRef;
    return context;
  } catch {
    return null;
  }
}

export function publicSapContext(context) {
  try { return context === null || context === undefined ? null : normalizeSapContext(context); }
  catch { return null; }
}
