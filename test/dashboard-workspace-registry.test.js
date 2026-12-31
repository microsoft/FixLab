import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createWorkspaceRegistry } from "../dashboard/workspace-registry.js";

const workspace = (name) => join(process.cwd(), "reviewed-workspace-fixtures", name);

function memoryStore(legacy = []) {
  let saved = [];
  return {
    readLegacy: () => legacy,
    readSaved: () => saved,
    updateSaved(update) {
      const next = update(saved);
      if (next) { saved = next; }
    }
  };
}

test("reviewed workspace registry discovers existing entries and persists validated selections", () => {
  const store = memoryStore([workspace("one"), workspace("missing"), workspace("one")]);
  const approved = new Set([workspace("one"), workspace("two")]);
  const validate = (path) => approved.has(path) ? path : null;
  const registry = createWorkspaceRegistry({ store, validate });
  assert.deepEqual(registry.list().workspaces, [workspace("one")]);
  assert.match(registry.list().warning, /unavailable/u);
  assert.equal(registry.remember(workspace("two")), true);
  assert.equal(registry.remember(workspace("two")), true);
  const reloaded = createWorkspaceRegistry({ store, validate });
  assert.deepEqual(reloaded.list().workspaces, [workspace("two"), workspace("one")]);
  approved.delete(workspace("two"));
  assert.deepEqual(reloaded.list().workspaces, [workspace("one")]);
});

test("workspace registry suppresses sensitive paths and fails safely on storage errors", () => {
  const fakeToken = ["sk", "-", "a".repeat(36)].join("");
  const store = memoryStore([workspace(`repo-${fakeToken}`), workspace("safe")]);
  store.updateSaved = () => { throw new Error(fakeToken); };
  const registry = createWorkspaceRegistry({ store, validate: (path) => path });
  assert.deepEqual(registry.list().workspaces, [workspace("safe")]);
  assert.equal(registry.remember(workspace(`repo-${fakeToken}`)), false);
  assert.equal(registry.remember(workspace("safe")), false);
  assert.doesNotMatch(JSON.stringify(registry.list()), new RegExp(fakeToken, "u"));
  store.readLegacy = () => { throw new Error(fakeToken); };
  assert.deepEqual(registry.list().workspaces, []);
  assert.match(registry.list().warning, /unavailable/u);
});

test("workspace registry does not overwrite a full saved registry", () => {
  const store = memoryStore();
  store.updateSaved(() => Array.from({ length: 50 }, (_, index) => workspace(`repo-${index}`)));
  const registry = createWorkspaceRegistry({ store, validate: (path) => path });
  assert.equal(registry.remember(workspace("another")), false);
  assert.equal(store.readSaved().length, 50);
  assert.match(registry.list().warning, /could not be saved/u);
});
