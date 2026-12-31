import assert from "node:assert/strict";
import test from "node:test";
import {
  applyProviderSettings,
  inspectProviderSettings,
  normalizeConnectionRef,
  normalizeSapContext,
  publicProviderMetadata,
  publicSapContext
} from "../dashboard/provider-settings.js";

test("SAP references are normalized and invalid or sensitive input is never echoed", () => {
  assert.deepEqual(normalizeSapContext({ system: " QAS ", package: "$TMP", objectRef: "/ABC/CL_NAME" }), {
    system: "QAS", client: "", package: "$TMP", transport: "", objectRef: "/ABC/CL_NAME"
  });
  assert.equal(normalizeConnectionRef(" approved/connection-1 "), "approved/connection-1");
  const fakeToken = ["sk", "-", "a".repeat(36)].join("");
  for (const input of [
    { system: `model ${fakeToken}` }, { system: "https://example.test" }, { system: "password" },
    { system: "x".repeat(121) }, { system: 1 }, { extra: "value" }, [], null
  ]) {
    assert.throws(() => normalizeSapContext(input), (error) => !error.message.includes(fakeToken));
  }
  assert.throws(() => normalizeConnectionRef(`model ${fakeToken}`), (error) => !error.message.includes(fakeToken));
});

test("reviewed SAP setup is opt-in and preserves unrelated profile and provider data", () => {
  const profile = { workspaceType: "repository", custom: { keep: true },
    provider: { type: "approved-connection", custom: "keep" } };
  assert.equal(applyProviderSettings(profile, {}), profile);
  const configured = applyProviderSettings(profile, {
    sapProviderEnabled: true, sapSystem: " QAS ", sapClient: "100", sapConnectionRef: "approved/QAS"
  });
  assert.deepEqual(configured, {
    workspaceType: "repository", custom: { keep: true }, sapDevelopmentEnabled: true,
    provider: { type: "approved-connection", custom: "keep", connectionRef: "approved/QAS",
      system: "QAS", client: "100", package: "", transport: "", objectRef: "" }
  });
  assert.equal(profile.workspaceType, "repository");
  assert.equal(applyProviderSettings(configured, inspectProviderSettings(configured)), configured);
  const legacy = { ...configured, workspaceType: "connected-system" };
  assert.equal(applyProviderSettings(legacy, { sapProviderEnabled: true, sapClient: "200" }).workspaceType,
    "connected-system");
  const legacyHybrid = { ...configured, workspaceType: "hybrid" };
  assert.equal(applyProviderSettings(legacyHybrid, { sapProviderEnabled: true, sapClient: "200" }).workspaceType,
    "hybrid");
  assert.equal(applyProviderSettings({}, { sapProviderEnabled: true, sapSystem: "QAS" }).workspaceType, "repository");
  assert.deepEqual(applyProviderSettings(configured, { sapProviderEnabled: false }),
    { ...configured, sapDevelopmentEnabled: false });
});

test("SAP setup rejects incomplete, incompatible and hidden sensitive settings", () => {
  assert.throws(() => applyProviderSettings({}, { sapProviderEnabled: true }), /connection or system/u);
  assert.throws(() => applyProviderSettings({ provider: { type: "other" } },
    { sapProviderEnabled: true, sapSystem: "QAS" }), /provider type/u);
  const fakeToken = ["sk", "-", "a".repeat(36)].join("");
  assert.throws(() => applyProviderSettings({}, { sapProviderEnabled: false, sapSystem: fakeToken }),
    (error) => !error.message.includes(fakeToken));
  assert.throws(() => applyProviderSettings({}, { sapSystem: fakeToken }),
    (error) => !error.message.includes(fakeToken));
  assert.throws(() => inspectProviderSettings({ provider: { type: "approved-connection", password: fakeToken } }),
    (error) => !error.message.includes(fakeToken));
});

test("public SAP metadata excludes unreviewed fields and fails closed on unsafe legacy values", () => {
  assert.deepEqual(publicProviderMetadata({ type: "approved-connection", connectionRef: "approved/QAS",
    system: "QAS", custom: "not exposed" }),
  { type: "approved-connection", connectionRef: "approved/QAS", configured: true });
  assert.deepEqual(publicSapContext({ system: "QAS" }),
    { system: "QAS", client: "", package: "", transport: "", objectRef: "" });
  const fakeToken = ["sk", "-", "a".repeat(36)].join("");
  assert.equal(publicProviderMetadata({ type: "approved-connection", secret: fakeToken }), null);
  assert.equal(publicProviderMetadata({ type: "approved-connection", connectionRef: fakeToken }), null);
  assert.equal(publicSapContext({ system: fakeToken }), null);
  assert.equal(publicSapContext({ system: "QAS", extra: "not exposed" }), null);
});
