import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { normalizeTestingInput } from "./testing.js";
import { buildAdoTestFile } from "./public/test-specifications.js";

export const MAX_SCREENSHOTS = 5;
export const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;
export const MAX_SCREENSHOT_TOTAL_BYTES = 8 * 1024 * 1024;
export const MAX_ADO_TEST_CASES = 20;
const azureDevOpsResource = "499b84ac-1321-427f-aa17-267ca6975798";
const imageTypes = new Map([
  ["image/png", new Set([".png"])],
  ["image/jpeg", new Set([".jpg", ".jpeg"])],
  ["image/webp", new Set([".webp"])]
]);
const imageMimeTypesByExtension = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"]
]);

function runGit(repository, args) {
  const result = spawnSync("git", args, {
    cwd: repository,
    encoding: "utf8",
    shell: false
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function extension(name) {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index).toLowerCase() : "";
}

function hasValidSignature(buffer, mimeType) {
  if (mimeType === "image/png") {
    return buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
  }
  if (mimeType === "image/jpeg") {
    return (
      buffer.length >= 4 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[buffer.length - 2] === 0xff &&
      buffer[buffer.length - 1] === 0xd9
    );
  }
  if (mimeType === "image/webp") {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  return false;
}

function decodeBase64(value) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value
    )
  ) {
    throw new Error("screenshot data must be valid base64");
  }
  const buffer = Buffer.from(value, "base64");
  if (buffer.toString("base64") !== value) {
    throw new Error("screenshot data must be canonical base64");
  }
  return buffer;
}

export function resolveArtifactRoot(repository) {
  const commonGitDirectory = runGit(repository, [
    "rev-parse",
    "--git-common-dir"
  ]);
  if (commonGitDirectory) {
    const gitDirectoryPath = isAbsolute(commonGitDirectory)
      ? commonGitDirectory
      : resolve(repository, commonGitDirectory);
    return join(
      realpathSync.native(gitDirectoryPath),
      "fixlab",
      "dashboard-artifacts"
    );
  }
  const identity = createHash("sha256")
    .update(resolve(repository))
    .digest("hex")
    .slice(0, 20);
  return join(tmpdir(), "fixlab-dashboard-artifacts", identity);
}

export function storeScreenshots({ repository, jobId, screenshots = [], createDirectory = false }) {
  if (!Array.isArray(screenshots)) {
    throw new Error("screenshots must be an array");
  }
  if (screenshots.length > MAX_SCREENSHOTS) {
    throw new Error(`at most ${MAX_SCREENSHOTS} screenshots are allowed`);
  }
  if (screenshots.length === 0 && !createDirectory) {
    return { directory: null, files: [] };
  }

  const prepared = [];
  let totalBytes = 0;
  for (const screenshot of screenshots) {
    if (!screenshot || typeof screenshot !== "object") {
      throw new Error("each screenshot must be an object");
    }
    const name =
      typeof screenshot.name === "string" ? screenshot.name.trim() : "";
    if (
      !name ||
      name !== basename(name) ||
      name.includes("/") ||
      name.includes("\\") ||
      name.includes("..")
    ) {
      throw new Error("screenshot names must not contain paths or traversal");
    }
    const mimeType =
      typeof screenshot.mimeType === "string"
        ? screenshot.mimeType.toLowerCase()
        : "";
    const allowedExtensions = imageTypes.get(mimeType);
    if (!allowedExtensions || !allowedExtensions.has(extension(name))) {
      throw new Error(
        "screenshots must be PNG, JPEG, or WebP with a matching extension"
      );
    }
    const buffer = decodeBase64(screenshot.base64);
    if (buffer.length > MAX_SCREENSHOT_BYTES) {
      throw new Error(
        `each screenshot must be at most ${MAX_SCREENSHOT_BYTES} bytes`
      );
    }
    totalBytes += buffer.length;
    if (totalBytes > MAX_SCREENSHOT_TOTAL_BYTES) {
      throw new Error(
        `screenshots must total at most ${MAX_SCREENSHOT_TOTAL_BYTES} bytes`
      );
    }
    if (!hasValidSignature(buffer, mimeType)) {
      throw new Error("screenshot content does not match its declared type");
    }
    prepared.push({ name, mimeType, buffer, extension: extension(name) });
  }

  const artifactRoot = resolveArtifactRoot(repository);
  const directory = join(artifactRoot, jobId);
  for (const path of [dirname(artifactRoot), artifactRoot]) {
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
      throw new Error("job artifact storage cannot use symbolic links");
    }
  }
  mkdirSync(artifactRoot, { recursive: true });
  mkdirSync(directory, { mode: 0o700 });
  try {
    const files = prepared.map((screenshot, index) => {
      const generatedName = `${String(index + 1).padStart(2, "0")}-${randomBytes(
        8
      ).toString("hex")}${screenshot.extension}`;
      const path = join(directory, generatedName);
      writeFileSync(path, screenshot.buffer, { flag: "wx", mode: 0o600 });
      return {
        name: screenshot.name,
        mimeType: screenshot.mimeType,
        bytes: screenshot.buffer.length,
        path
      };
    });
    return { directory, files };
  } catch (error) {
    removeArtifactDirectory(directory);
    throw error;
  }
}

export function removeArtifactDirectory(directory) {
  if (directory && existsSync(directory)) {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function pruneArtifactDirectories(
  repository,
  maxAgeMilliseconds = 7 * 24 * 60 * 60 * 1000
) {
  const artifactRoot = resolveArtifactRoot(repository);
  const cutoff = Date.now() - maxAgeMilliseconds;
  for (const root of [artifactRoot, join(artifactRoot, "evidence")]) {
    if (!existsSync(root)) { continue; }
    if (lstatSync(root).isSymbolicLink()) {
      throw new Error("job artifact storage cannot use symbolic links");
    }
    for (const name of readdirSync(root)) {
      if (!/^(?:\d{10,}-[a-f0-9]+|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(name)) {
        continue;
      }
      const directory = join(root, name);
      try {
        const details = lstatSync(directory);
        if (
          details.isDirectory() &&
          !details.isSymbolicLink() &&
          details.mtimeMs < cutoff
        ) {
          removeArtifactDirectory(directory);
        }
      } catch {
        // A concurrent cleanup may already have removed the directory.
      }
    }
  }
}

export function parseAzureDevOpsWorkItem(value, profile = {}) {
  const input = typeof value === "string" ? value.trim() : "";
  if (!input) {
    throw new Error("Azure DevOps work item URL or ID is required");
  }

  if (/^\d+$/.test(input)) {
    const organization = profile.azureDevOps?.organization;
    const project = profile.azureDevOps?.project;
    if (
      typeof organization !== "string" ||
      !organization.trim() ||
      typeof project !== "string" ||
      !project.trim()
    ) {
      throw new Error(
        "ID-only lookup requires azureDevOps.organization and azureDevOps.project in the repository profile"
      );
    }
    const id = Number(input);
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new Error("work item ID must be a positive safe integer");
    }
    return {
      organization: organization.trim(),
      project: project.trim(),
      id
    };
  }

  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("work item must be a numeric ID or full dev.azure.com URL");
  }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "dev.azure.com") {
    throw new Error("work item URL must use https://dev.azure.com");
  }
  const segments = url.pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment));
  const editIndex = segments.findIndex(
    (segment, index) =>
      segment.toLowerCase() === "_workitems" &&
      segments[index + 1]?.toLowerCase() === "edit"
  );
  const id = editIndex >= 0 ? segments[editIndex + 2] : null;
  if (
    segments.length < 5 ||
    editIndex !== 2 ||
    !/^\d+$/.test(id ?? "")
  ) {
    throw new Error(
      "work item URL must match https://dev.azure.com/{organization}/{project}/_workitems/edit/{id}"
    );
  }
  const numericId = Number(id);
  if (!Number.isSafeInteger(numericId) || numericId < 1) {
    throw new Error("work item ID must be a positive safe integer");
  }
  return {
    organization: segments[0],
    project: segments[1],
    id: numericId
  };
}

export function parseAzureDevOpsTestSource(value, profile = {}) {
  const input = typeof value === "string" ? value.trim() : "";
  if (!input || input.length > 2000) {
    throw new Error("provide an ADO test-case ID, test-case URL, or Test Plans suite URL");
  }
  if (/^\d+$/u.test(input)) {
    return { kind: "test-case", ...parseAzureDevOpsWorkItem(input, profile) };
  }
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("provide a valid HTTPS Azure DevOps test-case or suite URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw new Error("ADO test URLs must use HTTPS without credentials or a custom port");
  }
  const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  let organization;
  if (url.hostname.toLowerCase() === "dev.azure.com") {
    organization = segments.shift();
  } else {
    const match = /^([a-z0-9][a-z0-9-]*)\.visualstudio\.com$/iu.exec(url.hostname);
    if (!match) {
      throw new Error("ADO test URLs must use dev.azure.com or an organization.visualstudio.com host");
    }
    organization = match[1];
    if (segments[0]?.toLowerCase() === "defaultcollection") {
      segments.shift();
    }
  }
  const project = segments.shift();
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/iu.test(organization ?? "") ||
      typeof project !== "string" || !project || project.length > 200 ||
      /[\\/\u0000-\u001f]/u.test(project) || [".", ".."].includes(project)) {
    throw new Error("ADO test URLs require a valid organization and project");
  }
  const base = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}`;
  if (segments.length === 2 && segments[0].toLowerCase() === "_testplans" &&
      ["define", "execute"].includes(segments[1].toLowerCase())) {
    const planId = url.searchParams.get("planId");
    const suiteId = url.searchParams.get("suiteId");
    for (const id of [planId, suiteId]) {
      if (!/^[1-9]\d*$/u.test(id ?? "") || !Number.isSafeInteger(Number(id)) || Number(id) > 2147483647) {
        throw new Error("Test Plans links must include positive planId and suiteId values; select a suite, not the whole plan");
      }
    }
    return {
      kind: "suite", organization, project,
      planId: Number(planId), suiteId: Number(suiteId),
      webUrl: `${base}/_testPlans/define?planId=${planId}&suiteId=${suiteId}`
    };
  }
  const target = parseAzureDevOpsWorkItem(`${base}/${segments.join("/")}`, profile);
  return { kind: "test-case", ...target };
}

function testCaseText(value) {
  return sanitizeAzureDevOpsHtml(sanitizeAzureDevOpsHtml(value));
}

function testCaseXml(value, label) {
  if (value === undefined || value === null || value === "") {
    return "";
  }
  if (typeof value !== "string" || Buffer.byteLength(value) > 64 * 1024 ||
      /<!DOCTYPE|<!ENTITY/iu.test(value)) {
    throw new Error(`ADO ${label} must be bounded XML without document types or entities`);
  }
  return value;
}

function sharedParameterId(value, organization) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("ADO shared-parameter reference is not a valid URL");
  }
  const sameOrganization = url.hostname.toLowerCase() === "dev.azure.com"
    ? decodeURIComponent(url.pathname.split("/")[1] ?? "").toLowerCase() === organization.toLowerCase()
    : url.hostname.toLowerCase() === `${organization}.visualstudio.com`.toLowerCase();
  const match = /\/_apis\/wit\/workitems\/([1-9]\d*)\/?$/iu.exec(url.pathname);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") ||
      !sameOrganization || !match || !Number.isSafeInteger(Number(match[1]))) {
    throw new Error("ADO shared parameters must reference work items in the same organization");
  }
  return Number(match[1]);
}

export function sanitizeAzureDevOpsHtml(value) {
  if (typeof value !== "string" || !value.trim()) {
    return "";
  }
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6])\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
      String.fromCodePoint(Number.parseInt(code, 16))
    )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function workItemText(value, maximumLength) {
  return sanitizeAzureDevOpsHtml(value).slice(0, maximumLength);
}

function defaultTokenProvider() {
  const result = spawnSync(
    "az",
    [
      "account",
      "get-access-token",
      "--resource",
      azureDevOpsResource,
      "--query",
      "accessToken",
      "--output",
      "tsv"
    ],
    {
      encoding: "utf8",
      shell: process.platform === "win32",
      windowsHide: true
    }
  );
  const token = result.status === 0 ? result.stdout.trim() : "";
  if (!token) {
    throw new Error(
      "Azure CLI authentication is unavailable. Install Azure CLI and run az login with access to the requested Azure DevOps organization."
    );
  }
  return token;
}

function defaultRequestJson(url, token, { onHeaders } = {}) {
  return new Promise((resolveRequest, reject) => {
    const request = httpsRequest(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`
        }
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size <= 2 * 1024 * 1024) {
            chunks.push(chunk);
          }
        });
        response.on("end", () => {
          if (size > 2 * 1024 * 1024) {
            reject(new Error("Azure DevOps response exceeded 2 MiB"));
            return;
          }
          const text = Buffer.concat(chunks).toString("utf8");
          if (response.statusCode < 200 || response.statusCode >= 300) {
            reject(
              new Error(
                `Azure DevOps returned HTTP ${response.statusCode}. Verify the work item and your access.`
              )
            );
            return;
          }
          try {
            onHeaders?.(response.headers);
            resolveRequest(JSON.parse(text));
          } catch {
            reject(new Error("Azure DevOps returned invalid JSON"));
          }
        });
      }
    );
    request.setTimeout(15000, () => {
      request.destroy(new Error("Azure DevOps request timed out"));
    });
    request.on("error", reject);
    request.end();
  });
}

function defaultRequestBuffer(url, token) {
  return new Promise((resolveRequest, reject) => {
    const request = httpsRequest(
      url,
      {
        method: "GET",
        headers: {
          Accept: "image/png,image/jpeg,image/webp",
          Authorization: `Bearer ${token}`
        }
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size <= MAX_SCREENSHOT_BYTES) {
            chunks.push(chunk);
          }
        });
        response.on("end", () => {
          if (response.statusCode < 200 || response.statusCode >= 300) {
            reject(
              new Error(
                `Azure DevOps image returned HTTP ${response.statusCode}`
              )
            );
            return;
          }
          if (size > MAX_SCREENSHOT_BYTES) {
            reject(
              new Error(
                `Azure DevOps image exceeded ${MAX_SCREENSHOT_BYTES} bytes`
              )
            );
            return;
          }
          resolveRequest({
            buffer: Buffer.concat(chunks),
            contentType: String(response.headers["content-type"] ?? "")
              .split(";")[0]
              .trim()
              .toLowerCase()
          });
        });
      }
    );
    request.setTimeout(15000, () => {
      request.destroy(new Error("Azure DevOps image request timed out"));
    });
    request.on("error", reject);
    request.end();
  });
}

function embeddedImageUrls(values) {
  const urls = [];
  for (const value of values) {
    if (typeof value !== "string") {
      continue;
    }
    const pattern = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
    for (const match of value.matchAll(pattern)) {
      const source = (match[1] ?? match[2] ?? "").replace(/&amp;/gi, "&");
      try {
        const url = new URL(source);
        if (
          url.protocol === "https:" &&
          url.hostname.toLowerCase() === "dev.azure.com" &&
          /\/_apis\/wit\/attachments\//i.test(url.pathname)
        ) {
          urls.push(url.toString());
        }
      } catch {
        // Ignore non-URL and relative image sources.
      }
    }
  }
  return urls;
}

function imageCandidates(item, fields, comments) {
  const candidates = [];
  for (const relation of item?.relations ?? []) {
    const name =
      typeof relation?.attributes?.name === "string"
        ? relation.attributes.name
        : "";
    if (
      relation?.rel === "AttachedFile" &&
      typeof relation.url === "string" &&
      imageMimeTypesByExtension.has(extension(name))
    ) {
      candidates.push({ url: relation.url, name });
    }
  }
  for (const url of embeddedImageUrls([
    fields["System.Description"],
    fields["Microsoft.VSTS.TCM.ReproSteps"],
    fields["Microsoft.VSTS.Common.AcceptanceCriteria"],
    ...comments.map((comment) => comment?.text)
  ])) {
    const parsed = new URL(url);
    candidates.push({
      url,
      name: parsed.searchParams.get("fileName") ?? ""
    });
  }
  return [
    ...new Map(
      candidates
        .filter(({ url }) => {
          try {
            const parsed = new URL(url);
            return (
              parsed.protocol === "https:" &&
              parsed.hostname.toLowerCase() === "dev.azure.com"
            );
          } catch {
            return false;
          }
        })
        .map((candidate) => [candidate.url, candidate])
    ).values()
  ];
}

function downloadedImageName(workItemId, candidate, mimeType, index) {
  const candidateName = basename(candidate.name || "");
  const candidateExtension = extension(candidateName);
  if (
    candidateName &&
    imageMimeTypesByExtension.get(candidateExtension) === mimeType
  ) {
    return `${workItemId}-${candidateName}`;
  }
  const generatedExtension = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp"
  }[mimeType];
  return `${workItemId}-azure-image-${index + 1}${generatedExtension}`;
}

export function createAzureDevOpsLoader({
  tokenProvider = defaultTokenProvider,
  requestJson = defaultRequestJson,
  requestBuffer = defaultRequestBuffer
} = {}) {
  async function loadTarget(target, token) {
    const apiUrl =
      `https://dev.azure.com/${encodeURIComponent(target.organization)}/` +
      `${encodeURIComponent(target.project)}/_apis/wit/workitems/` +
      `${target.id}?$expand=all&api-version=7.1`;
    const commentsUrl =
      `https://dev.azure.com/${encodeURIComponent(target.organization)}/` +
      `${encodeURIComponent(target.project)}/_apis/wit/workItems/` +
      `${target.id}/comments?$top=20&order=desc&api-version=7.1-preview.4`;
    const [item, commentResult] = await Promise.all([
      requestJson(apiUrl, token),
      requestJson(commentsUrl, token).then(
        (response) => ({ response, warning: "" }),
        () => ({
          response: { comments: [] },
          warning:
            "Azure DevOps comments could not be loaded. Verify comment access and retry if comments are required."
        })
      )
    ]);
    const commentResponse = commentResult.response;
    const fields = item?.fields ?? {};
    const fallbackWebUrl =
      `https://dev.azure.com/${encodeURIComponent(target.organization)}/` +
      `${encodeURIComponent(target.project)}/_workitems/edit/${target.id}`;
    const linkedWebUrl = item?._links?.html?.href;
    const webUrl =
      typeof linkedWebUrl === "string" &&
      /^https:\/\/dev\.azure\.com\//i.test(linkedWebUrl)
        ? linkedWebUrl
        : fallbackWebUrl;
    return {
      id: Number(fields["System.Id"] ?? item.id ?? target.id),
      title: workItemText(fields["System.Title"], 500),
      description: workItemText(fields["System.Description"], 10000),
      reproduction: workItemText(
        fields["Microsoft.VSTS.TCM.ReproSteps"],
        10000
      ),
      acceptanceCriteria: workItemText(
        fields["Microsoft.VSTS.Common.AcceptanceCriteria"],
        10000
      ),
      state: workItemText(fields["System.State"], 200),
      workItemType: workItemText(fields["System.WorkItemType"], 200),
      comments: (commentResponse?.comments ?? [])
        .filter((comment) => !comment?.isDeleted)
        .slice(0, 20)
        .map((comment) => ({
          author: workItemText(comment?.createdBy?.displayName, 200),
          createdAt:
            typeof comment?.createdDate === "string"
              ? comment.createdDate.slice(0, 100)
              : "",
          text: workItemText(comment?.text, 2000)
        }))
        .filter((comment) => comment.text),
      commentsWarning: commentResult.warning,
      imageCandidates: imageCandidates(
        item,
        fields,
        commentResponse?.comments ?? []
      ),
      webUrl
    };
  }

  async function loadImages(items, token) {
    let totalBytes = 0;
    let count = 0;
    for (const item of items) {
      item.screenshots = [];
      item.imagesWarning = "";
      for (const candidate of item.imageCandidates) {
        if (count >= MAX_SCREENSHOTS) {
          item.imagesWarning =
            "Additional Azure DevOps images were omitted by the five-image limit.";
          break;
        }
        try {
          const downloaded = await requestBuffer(candidate.url, token);
          const mimeType =
            imageTypes.has(downloaded.contentType)
              ? downloaded.contentType
              : imageMimeTypesByExtension.get(extension(candidate.name));
          if (
            !mimeType ||
            !hasValidSignature(downloaded.buffer, mimeType)
          ) {
            throw new Error("unsupported Azure DevOps image content");
          }
          if (
            totalBytes + downloaded.buffer.length >
            MAX_SCREENSHOT_TOTAL_BYTES
          ) {
            item.imagesWarning =
              "Additional Azure DevOps images were omitted by the total-size limit.";
            break;
          }
          item.screenshots.push({
            name: downloadedImageName(
              item.id,
              candidate,
              mimeType,
              count
            ),
            mimeType,
            base64: downloaded.buffer.toString("base64")
          });
          totalBytes += downloaded.buffer.length;
          count += 1;
        } catch {
          item.imagesWarning =
            "One or more Azure DevOps images could not be loaded.";
        }
      }
      delete item.imageCandidates;
    }
  }

  async function withAuthentication(operation) {
    let token;
    try {
      token = await tokenProvider();
      return await operation(token);
    } catch (error) {
      const message = String(error?.message ?? error);
      if (token && message.includes(token)) {
        throw new Error(message.split(token).join("[REDACTED]"));
      }
      throw new Error(message.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]"));
    } finally {
      token = null;
    }
  }

  function withToken(targets) {
    return withAuthentication(async (token) => {
      const items = await Promise.all(targets.map((target) => loadTarget(target, token)));
      await loadImages(items, token);
      return items;
    });
  }

  const loader = async ({ workItem, profile }) => {
    const [result] = await withToken([
      parseAzureDevOpsWorkItem(workItem, profile)
    ]);
    return result;
  };
  loader.loadMany = async ({ workItems, profile }) => {
    const targets = workItems.map((workItem) =>
      parseAzureDevOpsWorkItem(workItem, profile)
    );
    return withToken(targets);
  };
  loader.loadTestCases = async ({ source, profile, includeChildSuites = true }) => {
    const target = parseAzureDevOpsTestSource(source, profile);
    if (typeof includeChildSuites !== "boolean") {
      throw new Error("includeChildSuites must be a boolean");
    }
    return withAuthentication(async (token) => {
      const base = `https://dev.azure.com/${encodeURIComponent(target.organization)}/${encodeURIComponent(target.project)}`;
      const ids = new Set();
      if (target.kind === "test-case") {
        ids.add(target.id);
      } else {
        const continuations = new Set();
        let continuation = "";
        do {
          if (continuations.size >= 10 || continuations.has(continuation)) {
            throw new Error("ADO suite pagination exceeded its limit; select a smaller child suite");
          }
          continuations.add(continuation);
          const url = new URL(`${base}/_apis/testplan/Plans/${target.planId}/Suites/${target.suiteId}/TestCase`);
          url.searchParams.set("api-version", "7.1");
          url.searchParams.set("isRecursive", String(includeChildSuites));
          url.searchParams.set("expand", "false");
          if (continuation) {
            url.searchParams.set("continuationToken", continuation);
          }
          continuation = "";
          const page = await requestJson(url.href, token, {
            onHeaders(headers) {
              const next = headers["x-ms-continuationtoken"];
              if (next !== undefined && (typeof next !== "string" || next.length > 2000)) {
                throw new Error("ADO returned an invalid suite continuation token");
              }
              continuation = next ?? "";
            }
          });
          if (!Array.isArray(page?.value)) {
            throw new Error("ADO returned an invalid test-case list");
          }
          for (const entry of page.value) {
            const id = Number(entry?.workItem?.id);
            if (!Number.isSafeInteger(id) || id < 1) {
              throw new Error("ADO returned an invalid test-case ID");
            }
            ids.add(id);
          }
          if (ids.size > MAX_ADO_TEST_CASES) {
            throw new Error(`This suite contains more than ${MAX_ADO_TEST_CASES} cases; choose a smaller child suite or individual test case`);
          }
        } while (continuation);
      }
      if (!ids.size) {
        throw new Error("No test cases were found in this suite; enable child suites or select a populated suite");
      }
      const warnings = [];
      const sharedItems = new Map();
      const references = new Map();
      let stepCount = 0;
      async function readItem(id) {
        return requestJson(`${base}/_apis/wit/workitems/${id}?$expand=relations&api-version=7.1`, token);
      }
      async function readSteps(xml, ancestors = new Set()) {
        const lines = [];
        let stepNumber = 0;
        for (const match of xml.matchAll(/<(step|compref)\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/\1\s*>)/giu)) {
          if (++stepCount > 500) {
            throw new Error("ADO test steps exceed the 500-step import limit; choose fewer cases");
          }
          if (match[1].toLowerCase() === "compref") {
            const id = Number(/\bref\s*=\s*["'](\d+)["']/iu.exec(match[2])?.[1]);
            if (!Number.isSafeInteger(id) || id < 1 || ancestors.has(id) || ancestors.size >= 3) {
              throw new Error("ADO shared steps contain an invalid, cyclic or overly deep reference");
            }
            if (!sharedItems.has(id)) {
              if (sharedItems.size >= 20) {
                throw new Error("ADO shared steps exceed the 20-reference import limit");
              }
              const item = await readItem(id);
              if (item?.fields?.["System.WorkItemType"] !== "Shared Steps") {
                throw new Error(`ADO shared-step reference ${id} is not a Shared Steps work item`);
              }
              sharedItems.set(id, item);
            }
            const item = sharedItems.get(id);
            lines.push(`Shared steps #${id}: ${testCaseText(item.fields["System.Title"])}`);
            const sharedSteps = await readSteps(
              testCaseXml(item.fields["Microsoft.VSTS.TCM.Steps"], "shared steps"),
              new Set([...ancestors, id])
            );
            if (!sharedSteps.length) {
              throw new Error(`ADO shared steps ${id} contain no structured steps`);
            }
            lines.push(...sharedSteps);
            if (match[3]?.trim()) {
              lines.push(`Shared-step overrides (ADO XML):\n${match[3]}`);
            }
          } else {
            const values = [...(match[3] ?? "").matchAll(/<parameterizedString\b[^>]*>([\s\S]*?)<\/parameterizedString\s*>/giu)]
              .map((part) => testCaseText(part[1]));
            if (!values.length || values.length > 2) {
              throw new Error("ADO test case contains an unsupported step format; export its steps as a test file instead");
            }
            lines.push(`Step ${++stepNumber}\nAction: ${values[0] || "(not specified)"}\nExpected: ${values[1] || "(not specified)"}`);
          }
        }
        if (xml.trim() && !lines.length) {
          throw new Error("ADO test case has no readable steps; export its test specification as a file instead");
        }
        return lines;
      }
      const cases = [];
      let totalBytes = 0;
      for (const id of ids) {
        const item = await readItem(id);
        const fields = item?.fields ?? {};
        if (fields["System.WorkItemType"] !== "Test Case") {
          throw new Error(`ADO work item ${id} is not a Test Case; use bug intake for bugs and stories`);
        }
        const referenceIds = [];
        for (const relation of item.relations ?? []) {
          if (!/SharedParameter/iu.test(relation.rel ?? "")) {
            continue;
          }
          const parameterId = sharedParameterId(relation.url, target.organization);
          if (!references.has(parameterId)) {
            if (references.size >= 20) {
              throw new Error("ADO shared parameters exceed the 20-reference import limit");
            }
            const shared = await readItem(parameterId);
            if (shared?.fields?.["System.WorkItemType"] !== "Shared Parameter") {
              throw new Error(`ADO reference ${parameterId} is not a Shared Parameter work item`);
            }
            const parameterXml = testCaseXml(shared.fields["Microsoft.VSTS.TCM.Parameters"], "shared parameters");
            const parameterData = testCaseXml(shared.fields["Microsoft.VSTS.TCM.LocalDataSource"], "shared parameter data");
            if (!parameterXml && !parameterData) {
              throw new Error(`ADO shared parameter ${parameterId} contains no readable parameter data`);
            }
            references.set(parameterId, {
              id: parameterId,
              content: [
                `# Shared parameters ${parameterId}: ${testCaseText(shared.fields["System.Title"])}`,
                `Source: ${base}/_workitems/edit/${parameterId}`,
                parameterXml,
                parameterData
              ].filter(Boolean).join("\n\n")
            });
          }
          referenceIds.push(parameterId);
        }
        const title = testCaseText(fields["System.Title"]);
        const webUrl = `${base}/_workitems/edit/${id}`;
        const steps = await readSteps(testCaseXml(fields["Microsoft.VSTS.TCM.Steps"], "test steps"));
        if (!steps.length) {
          warnings.push(`Test case ${id} has no structured steps; review its description before generating tests.`);
        }
        const parameters = testCaseXml(fields["Microsoft.VSTS.TCM.Parameters"], "parameters");
        const data = testCaseXml(fields["Microsoft.VSTS.TCM.LocalDataSource"], "parameter data");
        const content = [
          `# ADO Test Case ${id}: ${title}`,
          `Source: ${webUrl}`,
          target.kind === "suite" ? `Suite: ${target.webUrl}` : "",
          "Read-only test specification. This is not permission to change environments or execute business writes.",
          testCaseText(fields["System.Description"]),
          ...steps,
          referenceIds.length ? `Shared parameter definitions: ${referenceIds.map((value) => `#${value}`).join(", ")} (included once at the end of this specification).` : "",
          parameters ? `Parameters (ADO XML):\n${parameters}` : "",
          data ? `Parameter data (ADO XML):\n${data}` : ""
        ].filter(Boolean).join("\n\n");
        totalBytes += Buffer.byteLength(content) + 10;
        if (totalBytes > 64 * 1024) {
          throw new Error("Imported test specifications exceed 64 KiB; choose a smaller suite or an individual case");
        }
        cases.push({ id, title, webUrl, content, referenceIds });
      }
      normalizeTestingInput({
        files: [buildAdoTestFile(cases, [...references.values()])]
      }, undefined, {});
      return {
        source: target.kind === "suite" ? target.webUrl : `${base}/_workitems/edit/${target.id}`,
        cases,
        references: [...references.values()],
        warnings
      };
    });
  };
  return loader;
}

export function loadRepositoryProfile(repository) {
  return JSON.parse(
    readFileSync(
      join(repository, ".github", "fixlab", "repository-profile.json"),
      "utf8"
    )
  );
}
