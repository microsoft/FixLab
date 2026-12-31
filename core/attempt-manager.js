import { randomUUID } from "node:crypto";
import { revokeAttemptGrants } from "../security/authorization-policy.js";

export function createExecutionAttempt({
  jobId,
  ownerId,
  workspaceId,
  sourceRevision,
  workingTreeFingerprint = "",
  targetId = null,
  environment = "local",
  mode = "full",
  policyRevision = "v1"
}) {
  if (!jobId || !ownerId || !workspaceId || !sourceRevision) {
    throw new Error(
      "attempt requires jobId, ownerId, workspaceId and sourceRevision"
    );
  }
  return Object.freeze({
    attemptId: randomUUID(),
    jobId,
    ownerId,
    workspaceId,
    sourceRevision,
    workingTreeFingerprint,
    targetId,
    environment,
    mode,
    policyRevision,
    startTime: new Date().toISOString()
  });
}

export function createNextAttempt(previousAttempt, changes = {}) {
  revokeAttemptGrants(previousAttempt.attemptId);
  return createExecutionAttempt({
    jobId: previousAttempt.jobId,
    ownerId: previousAttempt.ownerId,
    workspaceId: previousAttempt.workspaceId,
    sourceRevision:
      changes.sourceRevision ?? previousAttempt.sourceRevision,
    workingTreeFingerprint:
      changes.workingTreeFingerprint ?? previousAttempt.workingTreeFingerprint,
    targetId:
      Object.hasOwn(changes, "targetId")
        ? changes.targetId
        : previousAttempt.targetId,
    environment:
      changes.environment ?? previousAttempt.environment,
    mode: changes.mode ?? previousAttempt.mode,
    policyRevision:
      changes.policyRevision ?? previousAttempt.policyRevision
  });
}
