import { createExecutionAttempt } from "./attempt-manager.js";

export function createExecutionContext(options) {
  const attempt = createExecutionAttempt(options);
  return Object.freeze({
    attempt,
    components: Object.freeze([...(options.components ?? [])]),
    selectedTargets: Object.freeze([...(options.selectedTargets ?? [])]),
    profileDigest: options.profileDigest ?? null,
    result: null
  });
}
