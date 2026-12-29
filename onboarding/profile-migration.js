export function migrateProfile(profile) {
  if (!profile || typeof profile !== "object") {
    throw new Error("repository profile must be an object");
  }
  if (profile.schemaVersion === 2) {
    return {
      ...profile,
      workspaceType: profile.workspaceType ?? "repository",
      provider: profile.provider ?? null,
      guidance: {
        discoverLocalInstructions: true,
        discoverInstalledSkills: true,
        externalSkillSources: [],
        allowGenericGuidance: true,
        ...(profile.guidance ?? {})
      },
      ai: {
        defaultModel: null,
        taskModels: {},
        ...(profile.ai ?? {})
      }
    };
  }
  const migrated = {
    ...profile,
    schemaVersion: 2,
    workspaceType: profile.workspaceType ?? "repository",
    provider: profile.provider ?? null,
    guidance: {
      discoverLocalInstructions: true,
      discoverInstalledSkills: true,
      externalSkillSources: [],
      allowGenericGuidance: true,
      ...(profile.guidance ?? {})
    },
    ai: {
      defaultModel: null,
      taskModels: {},
      ...(profile.ai ?? {})
    },
    testing: profile.testing ?? {
      runners: [],
      includeDependentComponents: true
    },
    components: Array.isArray(profile.components)
      ? profile.components.map((component) => ({
          id:
            typeof component.name === "string"
              ? component.name
              : typeof component.id === "string"
                ? component.id
                : "component",
          technology: "unknown",
          paths: Array.isArray(component.paths) ? [...component.paths] : [],
          testPatterns: Array.isArray(component.testPatterns)
            ? [...component.testPatterns]
            : [],
          capabilities: ["build", "unit-test"]
        }))
      : []
  };
  if (profile.validation?.testing && profile.testing) {
    throw new Error("conflicting testing configuration in legacy profile");
  }
  if (profile.validation?.testing) {
    migrated.testing = profile.validation.testing;
  }
  if (profile.validation?.commands) {
    migrated.testing = {
      ...migrated.testing,
      commands: { ...profile.validation.commands }
    };
  }
  return migrated;
}
