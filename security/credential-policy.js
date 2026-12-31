import { isAbsolute, relative, resolve } from "node:path";

const credentialPatterns = [
  /\b(?:Cookie|Set-Cookie)\s*:\s*[^\r\n]*/gi,
  /(?:\bAuthorization\b\s*:\s*(?:Bearer|Basic|Negotiate|NTLM)\s+|\bBearer\s+)[^\s,;]+/gi,
  /\b(?:password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|authorization|bearer|cookie|client[_-]?secret|api[_-]?key|account[_-]?key|access[_-]?key|shared[_-]?access[_-]?key)\b["']?\s*(?:=|:)\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+)/gi,
  /(--(?:password|passwd|pwd|secret|access[-_]?token|refresh[-_]?token|token|authorization|bearer|cookie|client[-_]?secret|api[-_]?key|account[-_]?key|access[-_]?key|shared[-_]?access[-_]?key)(?:=|\s+))(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\S+)/gi,
  /https?:\/\/[^\s/"'<>]*@/gi,
  // Other schemes allow a bare user name (ssh://git@host), so only a password is a credential.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:"'<>]*:[^\s/"'<>]+@/gi,
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{22,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/gi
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

// Only recognizable token formats, so ordinary test code that names a password or token still passes.
export function containsCredentialToken(value) {
  const pattern = credentialPatterns.at(-1);
  pattern.lastIndex = 0;
  return pattern.test(value);
}

export function assertSafeUrl(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("URL is required");
  }
  const url = new URL(value);
  // Sign-in redirects also return tokens in the fragment (#id_token=... or #/callback?code=...).
  const fragment = new URLSearchParams(url.hash.slice(1).replace(/^[^?=&]*\?/u, ""));
  const credentialQuery = [...url.searchParams, ...fragment].some(([key, secret]) => {
    const normalizedKey = key.replace(/([a-z0-9])([A-Z])/gu, "$1_$2");
    return secret && /^code$|(?:^|[-_])(?:token|key|secret|password|credential|authorization|signature|sig|auth)(?:$|[-_])/iu.test(normalizedKey);
  });
  if (url.username || url.password || credentialQuery || containsCredential(value)) {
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
