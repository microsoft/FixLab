export function buildAdoTestFile(cases, references = []) {
  const requiredIds = new Set(cases.flatMap((item) => item.referenceIds ?? []));
  const definitions = new Map(references.map((item) => [item.id, item]));
  const shared = [];
  for (const id of requiredIds) {
    const definition = definitions.get(id);
    if (!definition || typeof definition.content !== "string") {
      throw new Error(`ADO test specification is missing shared definition ${id}; reload the test cases`);
    }
    shared.push(definition.content);
  }
  return {
    name: "ado-test-cases.md",
    content: [...cases.map((item) => item.content), ...shared].join("\n\n---\n\n")
  };
}
