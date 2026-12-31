import { safeRuntimeText } from "./runtime-requests.js";
import { containsCredential } from "../security/credential-policy.js";

export const MODEL_SETTING_FIELDS = Object.freeze([
  { key: "aiDefaultModel", label: "Default model (empty inherits; default selects Copilot default).", type: "text", optional: true },
  { key: "aiSapDevelopmentModel", label: "SAP development model (empty inherits the default).", type: "text", optional: true },
  { key: "aiBrowserValidationModel", label: "Browser validation model (empty inherits the default).", type: "text", optional: true },
  { key: "aiSecurityRemediationModel", label: "Security remediation model (empty inherits the default).", type: "text", optional: true }
]);

const taskFields = Object.freeze({
  aiSapDevelopmentModel: "sapDevelopment",
  aiBrowserValidationModel: "browserValidation",
  aiSecurityRemediationModel: "securityRemediation"
});

export function safeModelText(value, limit = 128) {
  return safeRuntimeText(value, limit) &&
    !containsCredential(value) &&
    !/(?:^|[^A-Za-z0-9_-])(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16})(?![A-Za-z0-9_-])/u.test(value);
}

function catalogRequired() {
  return Object.assign(new Error("An authenticated model catalog is required for model preferences."),
    { code: "FIXLAB_MODEL_CATALOG_REQUIRED" });
}

function modelValue(value) {
  if (value === undefined || value === null || value === "") { return ""; }
  if (typeof value !== "string" || !safeModelText(value)) {
    throw new Error("Invalid model preference.");
  }
  const trimmed = value.trim();
  return trimmed.toLowerCase() === "default" ? "" : trimmed;
}

function taskKey(value) {
  if (value === undefined || value === null || value === "") { return ""; }
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(value) ||
      ["constructor", "prototype"].includes(value) || !safeModelText(value, 64)) {
    throw new Error("Invalid task type.");
  }
  return value;
}

function preferenceText(value) {
  if (value === undefined || value === null) { return ""; }
  if (typeof value !== "string" || !safeModelText(value)) {
    throw new Error("Invalid profile model preferences.");
  }
  return value;
}

export function inspectProfileModelPreferences(profile) {
  const ai = profile?.ai;
  if (ai !== undefined && ai !== null && (typeof ai !== "object" || Array.isArray(ai))) {
    throw new Error("Invalid profile model preferences.");
  }
  const tasks = ai?.taskModels;
  if (tasks !== undefined && tasks !== null && (typeof tasks !== "object" || Array.isArray(tasks))) {
    throw new Error("Invalid profile task model preferences.");
  }
  return {
    aiDefaultModel: preferenceText(ai?.defaultModel),
    ...Object.fromEntries(Object.entries(taskFields).map(([field, task]) =>
      [field, preferenceText(tasks && Object.hasOwn(tasks, task) ? tasks[task] : undefined)]))
  };
}

/**
 * @param {string[]} selections
 * @param {{catalog?: Array<string | {id?: string}>, validateModel?: (model: string, runtime: string) => string, runtime?: string}} [options]
 */
export function verifyProfileModelSelections(selections, { catalog, validateModel, runtime = "copilot" } = {}) {
  if (!Array.isArray(selections) || selections.some((model) =>
    typeof model !== "string" || !model || !safeModelText(model))) {
    throw new Error("Invalid reviewed model selections.");
  }
  if (!selections.length) { return; }
  if (!Array.isArray(catalog)) {
    throw catalogRequired();
  }
  if (typeof validateModel !== "function") { throw new Error("Invalid model selection configuration."); }
  for (const model of selections) {
    if (validateModel(model, runtime) !== model || !catalog.some((entry) => {
      const id = typeof entry === "string" ? entry : entry?.id;
      return typeof id === "string" && safeModelText(id) && id === model;
    })) {
      throw new Error("A selected model is not available in the authenticated catalog.");
    }
  }
}

export function applyProfileModelPreferences(profile, values, options = {}) {
  if (!profile || typeof profile !== "object" || Array.isArray(profile) ||
      !values || typeof values !== "object" || Array.isArray(values)) {
    throw new Error("Invalid profile model preferences.");
  }
  const previous = inspectProfileModelPreferences(profile);
  const changed = MODEL_SETTING_FIELDS.filter(({ key }) =>
    Object.hasOwn(values, key) && values[key] !== previous[key]);
  if (!changed.length) { return { profile, modelSelections: [] }; }
  const ai = { ...(profile.ai ?? {}) };
  const tasks = { ...(ai.taskModels ?? {}) };
  const selections = [];
  for (const { key } of changed) {
    const value = preferenceText(values[key]).trim();
    let model = value;
    if (value && value.toLowerCase() !== "default") {
      if (typeof options.validateModel !== "function" && Array.isArray(options.catalog)) {
        throw new Error("Invalid model selection configuration.");
      }
      if (typeof options.validateModel === "function") {
        model = options.validateModel(value, options.runtime ?? "copilot");
      }
      if (!model || !safeModelText(model)) { throw new Error("Invalid model preference."); }
      selections.push(model);
    } else if (value) {
      model = "default";
    }
    if (key === "aiDefaultModel") {
      ai.defaultModel = model || null;
    } else if (model) {
      tasks[taskFields[key]] = model;
    } else {
      delete tasks[taskFields[key]];
    }
  }
  verifyProfileModelSelections(selections, options);
  if (changed.some(({ key }) => key !== "aiDefaultModel")) { ai.taskModels = tasks; }
  return { profile: { ...profile, ai }, modelSelections: [...new Set(selections)] };
}

/**
 * Legacy requests retain their existing model selection. Preference inheritance
 * is opt-in and needs an authenticated catalog supplied by the caller.
 * @param {{requestedModel?: string, taskType?: string, useModelPreference?: boolean, profile?: Record<string, any>, defaultModel?: string, runtime?: string, catalog?: Array<string | {id?: string}>, validateModel: (model: string, runtime: string) => string}} options
 */
export function resolveJobModelPreference({
  requestedModel, taskType, useModelPreference = false, profile = {},
  defaultModel = "", runtime = "copilot", catalog, validateModel
}) {
  if (typeof validateModel !== "function" || typeof useModelPreference !== "boolean") {
    throw new Error("Invalid model selection configuration.");
  }
  if (!useModelPreference) {
    const value = requestedModel ?? defaultModel;
    if (typeof value === "string" && !safeModelText(value)) {
      throw new Error("Invalid model selection.");
    }
    return { model: validateModel(value, runtime), source: "legacy" };
  }
  const key = taskKey(taskType);
  const explicit = modelValue(requestedModel);
  let selected = explicit;
  let source = explicit ? "explicit" : "";
  if (!source) {
    const ai = profile?.ai;
    if (ai !== undefined && ai !== null && (typeof ai !== "object" || Array.isArray(ai))) {
      throw new Error("Invalid profile model preferences.");
    }
    const tasks = ai?.taskModels;
    if (tasks !== undefined && tasks !== null && (typeof tasks !== "object" || Array.isArray(tasks))) {
      throw new Error("Invalid profile task model preferences.");
    }
    if (key && tasks && Object.hasOwn(tasks, key)) {
      selected = modelValue(tasks[key]);
      if (typeof tasks[key] === "string" && tasks[key].trim()) { source = "task"; }
    }
    if (!source) {
      selected = modelValue(ai?.defaultModel);
      if (typeof ai?.defaultModel === "string" && ai.defaultModel.trim()) { source = "profile"; }
    }
    if (!source) {
      selected = modelValue(defaultModel);
      if (selected) { source = "runtime"; }
    }
  }
  const model = validateModel(selected, runtime);
  if (!model) { return { model: "", source: source || "default" }; }
  if (!safeModelText(model)) { throw new Error("Invalid model preference."); }
  if (!Array.isArray(catalog)) {
    throw catalogRequired();
  }
  const available = catalog.some((entry) => {
    const id = typeof entry === "string" ? entry : entry?.id;
    return typeof id === "string" && safeModelText(id) && id === model;
  });
  if (!available) {
    throw new Error("The selected model is not available in the authenticated catalog.");
  }
  return { model, source };
}
