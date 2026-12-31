import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { assertContainedWorkspace, assertSafeUrl, containsCredential } from "../security/credential-policy.js";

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
      try {
        const url = assertSafeUrl(source.url);
        const revision = source.revision.trim();
        if (!revision || revision.length > 128 || /[\u0000-\u001f\u007f]/u.test(revision) || containsCredential(revision)) {
          continue;
        }
        sources.push({
          kind: "external-guidance",
          source: url.toString(),
          revision,
          approved: source.approved === true
        });
      } catch {
        continue;
      }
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
  const root = realpathSync(repository);
  const file = realpathSync(path);
  const relativePathToFile = relative(root, file);
  if (relativePathToFile === ".." || relativePathToFile.startsWith(`..${sep}`) ||
      isAbsolute(relativePathToFile)) {
    throw new Error("guidance path escapes the approved workspace");
  }
  return readFileSync(file, "utf8");
}
