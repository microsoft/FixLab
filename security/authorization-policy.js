const grants = new Map();

export function createAuthorizationGrant({
  capability,
  ownerId,
  attemptId,
  targetId = null,
  expiresAt,
  scope = "read"
}) {
  if (!capability || !ownerId || !attemptId) {
    throw new Error("authorization grants require capability, ownerId and attemptId");
  }
  const grantId = `${ownerId}:${attemptId}:${capability}`;
  const grant = Object.freeze({
    grantId,
    capability,
    ownerId,
    attemptId,
    targetId,
    scope,
    expiresAt:
      expiresAt ?? new Date(Date.now() + 30 * 60 * 1000).toISOString()
  });
  grants.set(grantId, grant);
  return grant;
}

export function authorize({ grant, capability, ownerId, attemptId, targetId = null }) {
  if (!grant || grants.get(grant.grantId) !== grant) {
    return false;
  }
  if (
    grant.capability !== capability ||
    grant.ownerId !== ownerId ||
    grant.attemptId !== attemptId ||
    grant.targetId !== targetId
  ) {
    return false;
  }
  return new Date(grant.expiresAt).getTime() > Date.now();
}

export function revokeAttemptGrants(attemptId) {
  for (const [grantId, grant] of grants) {
    if (grant.attemptId === attemptId) {
      grants.delete(grantId);
    }
  }
}
