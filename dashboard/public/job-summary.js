export function summaryText(value) {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  if (/(?:password|passwd|secret|token|authorization|bearer|cookie|connection.?string|private.?key|api[-_ ]?key)/iu.test(text) ||
      /\b(?:(?:account|access|shared[-_ ]?access)[-_ ]?key|pwd)\b["']?\s*[:=]\s*\S/iu.test(text) ||
      /\b(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-|sk-|(?:sk|rk)_(?:live|test)_|AIza)[A-Za-z0-9_-]{16,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./u.test(text)) {
    return "[Sensitive detail omitted]";
  }
  return text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/giu, "[Link omitted]").slice(0, 2000) || "Not recorded";
}

export function jobSummarySections(job, stageNames) {
  const stage = (name) => {
    const recorded = job.stages?.[name];
    return `${name}: ${summaryText(recorded?.status)} - ${summaryText(recorded?.message)}`;
  };
  const evidence = job.testEvidence;
  return [
    { heading: ["running", "queued", "holding", "held", "stopping"].includes(job.status) ? "Interim outcome" : "Recorded outcome", lines: [
      `Job: ${summaryText(job.id)} | Status: ${summaryText(job.status)}`,
      `Request: ${summaryText(job.request)}`,
      `Environment: ${summaryText(job.targetEnvironment)} | Application: ${summaryText(job.browserTarget)} | Mode: ${summaryText(job.mode)}`
    ] },
    { heading: "Root cause and changes (agent-reported)", lines: [
      "The following are recorded stage findings, not a newly generated RCA. A stage status alone does not establish a root cause.",
      ...["intake", "diagnosis", "reproduce", "fix", "review"].map(stage),
      ...(job.bugs ?? []).map((bug) => `${summaryText(bug.id)}: ${summaryText(bug.outcome)} | ${summaryText(bug.summary)}`)
    ] },
    { heading: "Tests and browser evidence", lines: [
      stage("local-stack"), stage("live-test"),
      `Scenario: ${evidence?.reported ? summaryText(evidence.scenario) : "Not verified"}`,
      `Data source: ${summaryText(evidence?.source)} | Mutation mode: ${summaryText(evidence?.mutationMode)}`,
      "Skipped or blocked checks are not passes. Agent-reported findings are not independent runner proof; synthetic checks do not prove live backend updates."
    ] },
    { heading: "Remaining gaps and next actions", lines: [
      ...stageNames.filter((name) => job.stages?.[name]?.status !== "passed").map(stage),
      ...(job.error ? [`Recorded error: ${summaryText(job.error)}`] : []),
      `Publication: ${stage("pr")}`,
      `PR readiness: ${summaryText(job.pullRequestReadiness?.message)}`,
      "Missing historical findings or logs cannot be reconstructed by this view. Deployed-site checks do not prove unpublished code."
    ] }
  ];
}
