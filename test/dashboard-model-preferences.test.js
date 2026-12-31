import assert from "node:assert/strict";
import test from "node:test";
import {
  applyProfileModelPreferences,
  inspectProfileModelPreferences,
  resolveJobModelPreference,
  safeModelText,
  verifyProfileModelSelections
} from "../dashboard/model-preferences.js";
import { validateCopilotModel } from "../dashboard/server.js";

const catalog = [{ id: "task-model" }, { id: "profile-model" }, { id: "server-model" }, { id: "hydrafusion" }];
const resolve = (options = {}) => resolveJobModelPreference({
  validateModel: validateCopilotModel,
  ...options
});

test("legacy model requests preserve explicit empty and server-default semantics without catalog access", () => {
  assert.deepEqual(resolve({ requestedModel: "", defaultModel: "server-model" }), { model: "", source: "legacy" });
  assert.deepEqual(resolve({ defaultModel: "server-model" }), { model: "server-model", source: "legacy" });
});

test("opt-in task preference overrides profile and server defaults without modifying profile", () => {
  const profile = { ai: { defaultModel: "profile-model", taskModels: { browserValidation: "task-model" } },
    extra: { preserve: true } };
  const original = structuredClone(profile);
  assert.deepEqual(resolve({ useModelPreference: true, taskType: "browserValidation", profile,
    defaultModel: "server-model", catalog }), { model: "task-model", source: "task" });
  assert.deepEqual(profile, original);
});

test("opt-in falls back from an absent task preference to profile, server and runtime defaults", () => {
  assert.deepEqual(resolve({ useModelPreference: true, taskType: "customTask",
    profile: { ai: { defaultModel: "profile-model" } }, defaultModel: "server-model", catalog }),
  { model: "profile-model", source: "profile" });
  assert.deepEqual(resolve({ useModelPreference: true, profile: {}, defaultModel: "server-model", catalog }),
    { model: "server-model", source: "runtime" });
  assert.deepEqual(resolve({ useModelPreference: true }), { model: "", source: "default" });
});

test("explicit opt-in model overrides configured preferences and uses existing model normalization", () => {
  assert.deepEqual(resolve({ useModelPreference: true, requestedModel: "HYDRAFUSION",
    taskType: "browserValidation", profile: { ai: { taskModels: { browserValidation: "task-model" } } }, catalog }),
  { model: "hydrafusion", source: "explicit" });
});

test("model preferences require an authenticated catalog and never echo unavailable IDs", () => {
  const input = { useModelPreference: true, profile: { ai: { defaultModel: "not-in-catalog" } } };
  assert.throws(() => resolve(input), (error) => error.code === "FIXLAB_MODEL_CATALOG_REQUIRED");
  assert.throws(() => resolve({ ...input, catalog }), (error) =>
    /not available/u.test(error.message) && !error.message.includes("not-in-catalog"));
});

test("model preference lookup rejects unsafe task keys and ignores inherited values", () => {
  assert.throws(() => resolve({ useModelPreference: true, taskType: "constructor", catalog }), /Invalid task type/u);
  const tasks = Object.create({ browserValidation: "task-model" });
  assert.deepEqual(resolve({ useModelPreference: true, taskType: "browserValidation",
    profile: { ai: { defaultModel: "profile-model", taskModels: tasks } }, catalog }),
  { model: "profile-model", source: "profile" });
});

test("default sentinel inherits preferences and invalid profiles fail closed", () => {
  assert.deepEqual(resolve({ useModelPreference: true, requestedModel: "default",
    profile: { ai: { defaultModel: "profile-model" } }, catalog }),
  { model: "profile-model", source: "profile" });
  assert.deepEqual(resolve({ useModelPreference: true, defaultModel: "server-model",
    profile: { ai: { defaultModel: "default" } }, catalog }), { model: "", source: "profile" });
  assert.deepEqual(resolve({ useModelPreference: true, taskType: "browserValidation",
    profile: { ai: { defaultModel: "profile-model", taskModels: { browserValidation: "default" } } }, catalog }),
  { model: "", source: "task" });
  assert.throws(() => resolve({ useModelPreference: true, profile: { ai: { taskModels: [] } }, catalog }),
    /Invalid profile task model/u);
});

test("credentials and incompatible runtime selections do not enter returned preferences", () => {
  const fakeToken = ["gh", "p_", "a".repeat(36)].join("");
  assert.throws(() => resolve({ useModelPreference: true, requestedModel: fakeToken, catalog: [fakeToken] }),
    (error) => !error.message.includes(fakeToken));
  const fakeApiKey = ["sk", "-", "a".repeat(36)].join("");
  assert.throws(() => inspectProfileModelPreferences({ ai: { defaultModel: fakeApiKey } }),
    (error) => !error.message.includes(fakeApiKey));
  assert.equal(safeModelText(`Model ${fakeApiKey}`), false);
  const googleKey = "AIza" + "B".repeat(35);
  assert.equal(safeModelText(`Model ${googleKey}`), false);
  assert.throws(() => inspectProfileModelPreferences({ ai: { defaultModel: googleKey } }), /Invalid profile model preferences/u);
  assert.equal(safeModelText("Model gpt-4o"), true);
  assert.throws(() => resolve({ useModelPreference: true, profile: { ai: { defaultModel: "profile-model" } },
    runtime: "agency", catalog }), /copilot runtime/u);
});

test("reviewed settings preserve existing profile fields and unchanged preferences without catalog access", () => {
  const profile = { ai: { defaultModel: "profile-model", taskModels: {
    browserValidation: "task-model", customTask: "custom-model"
  }, other: { keep: true } }, custom: { keep: true } };
  const before = structuredClone(profile);
  const values = inspectProfileModelPreferences(profile);
  assert.deepEqual(applyProfileModelPreferences(profile, values), { profile, modelSelections: [] });
  assert.deepEqual(profile, before);
  assert.deepEqual(applyProfileModelPreferences(profile, {}), { profile, modelSelections: [] });
});

test("reviewed settings update only selected model fields and preserve unrecognized preferences", () => {
  const profile = { ai: { defaultModel: "profile-model", taskModels: {
    browserValidation: "task-model", customTask: "custom-model"
  }, other: "preserved" }, other: true };
  const original = structuredClone(profile);
  const result = applyProfileModelPreferences(profile, {
    aiDefaultModel: "default", aiBrowserValidationModel: "", aiSecurityRemediationModel: "server-model"
  }, { catalog, validateModel: validateCopilotModel });
  assert.deepEqual(result.profile, { ai: { defaultModel: "default", taskModels: {
    customTask: "custom-model", securityRemediation: "server-model"
  }, other: "preserved" }, other: true });
  assert.deepEqual(result.modelSelections, ["server-model"]);
  assert.deepEqual(profile, original);
});

test("reviewed model changes require an authoritative catalog and revalidate at apply", () => {
  const profile = { ai: { defaultModel: "profile-model" } };
  const values = { aiDefaultModel: "task-model" };
  assert.throws(() => applyProfileModelPreferences(profile, values, { validateModel: validateCopilotModel }),
    (error) => error.code === "FIXLAB_MODEL_CATALOG_REQUIRED");
  const plan = applyProfileModelPreferences(profile, values, { catalog, validateModel: validateCopilotModel });
  assert.deepEqual(plan.modelSelections, ["task-model"]);
  assert.throws(() => verifyProfileModelSelections(plan.modelSelections, {
    catalog: [{ id: "profile-model" }], validateModel: validateCopilotModel
  }), /not available/u);
  assert.doesNotThrow(() => verifyProfileModelSelections(plan.modelSelections, {
    catalog, validateModel: validateCopilotModel
  }));
  assert.equal(profile.ai.defaultModel, "profile-model");
});

test("clearing preferences or choosing runtime default needs no catalog and rejects unsafe values", () => {
  const profile = { ai: { defaultModel: "profile-model", taskModels: { browserValidation: "task-model" } } };
  const result = applyProfileModelPreferences(profile, {
    aiDefaultModel: "default", aiBrowserValidationModel: ""
  });
  assert.deepEqual(result.profile.ai, { defaultModel: "default", taskModels: {} });
  assert.deepEqual(result.modelSelections, []);
  const fakeToken = ["gh", "p_", "a".repeat(36)].join("");
  assert.throws(() => applyProfileModelPreferences(profile, { aiDefaultModel: fakeToken }, {
    catalog: [fakeToken], validateModel: validateCopilotModel
  }), (error) => !error.message.includes(fakeToken));
});
