import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertContainedWorkspace } from "../security/credential-policy.js";

export function resolveGuidance(repository, profile = {}) {
  const guidance = profile.guidance ?? {};
  const sources = [];
  if (guidance.discoverLocalInstructions !== false) {
    for (const relativePath of [
      "AGENTS.md",
      ".github/copilot-instructions.md",
      ".github/instructions"
    ]) {
      const path = join(repository, relativePath);
      if (existsSync(path)) {
        sources.push({
          kind: "local-instruction",
          source: relativePath,
          revision: "workspace-local",
          approved: true
        });
      }
    }
  }
  if (guidance.discoverInstalledSkills !== false) {
    sources.push({
      kind: "installed-skills",
      source: "runtime-discovered",
      revision: "runtime-local",
      approved: true
    });
  }
  const externalSources = Array.isArray(guidance.externalSkillSources)
    ? guidance.externalSkillSources
    : [];
  for (const source of externalSources) {
    if (
      source &&
      typeof source.url === "string" &&
      typeof source.revision === "string"
    ) {
      sources.push({
        kind: "external-guidance",
        source: source.url,
        revision: source.revision,
        approved: source.approved === true
      });
    }
  }
  return {
    sources,
    allowGenericGuidance: guidance.allowGenericGuidance !== false
  };
}

export function readApprovedGuidanceFile(repository, relativePath) {
  const path = assertContainedWorkspace(repository, relativePath, "guidance path");
  if (typeof path !== "string" || path.trim() === "") {
    throw new Error("guidance file path is required");
  }
  return readFileSync(path, "utf8");
}
