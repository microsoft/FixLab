import { isAbsolute, relative, resolve } from "node:path";

const credentialPatterns = [
  /\b(?:password|passwd|secret|token|authorization|bearer|cookie|client[_-]?secret|api[_-]?key)\b["']?\s*(?:=|:)\s*(?:["'][^"']*["']|[^\s]+)/gi,
  /(--(?:password|passwd|secret|token|authorization|bearer|cookie|client-secret|api-key)\s+)(?:'[^']*'|"[^"]*"|\S+)/gi,
  /https?:\/\/[^\s/@]+@/gi
];

export function redactCredentials(value) {
  let text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) {
    return "";
  }
  for (const pattern of credentialPatterns) {
    text = text.replace(pattern, (match) => {
      if (match.includes("://")) {
        return "[REDACTED URL CREDENTIAL]";
      }
      return "[REDACTED]";
    });
  }
  return text;
}

export function containsCredential(value) {
  if (typeof value !== "string") {
    return false;
  }
  return credentialPatterns.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(value);
  });
}

export function assertSafeUrl(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("URL is required");
  }
  const url = new URL(value);
  if (url.username || url.password || containsCredential(value)) {
    throw new Error("credential-bearing URLs are not allowed");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("only HTTP(S) URLs are allowed");
  }
  return url;
}

export function assertContainedWorkspace(root, candidate, fieldName = "path") {
  if (typeof candidate !== "string" || !candidate.trim()) {
    throw new Error(`${fieldName} is required`);
  }
  const resolvedRoot = resolve(root);
  const resolvedCandidate = isAbsolute(candidate)
    ? resolve(candidate)
    : resolve(resolvedRoot, candidate);
  const relativePath = relative(resolvedRoot, resolvedCandidate);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`${fieldName} escapes the approved workspace`);
  }
  return resolvedCandidate;
}
