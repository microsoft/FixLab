import { jobSummarySections, summaryText } from "./job-summary.js";

const encoder = new TextEncoder();
const escapeXml = (value) => String(value ?? "").replace(/[&<>"']/gu, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"
})[character]).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, "");

export function safeJobLink(value, type) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash) { return ""; }
    const host = url.hostname.toLowerCase();
    const path = url.pathname;
    if (type === "ado" && (
      host === "dev.azure.com" && /^\/[^/]+\/[^/]+\/_workitems\/edit\/\d+\/?$/iu.test(path) ||
      /^[a-z0-9-]+\.visualstudio\.com$/u.test(host) && /^\/[^/]+\/_workitems\/edit\/\d+\/?$/iu.test(path)
    )) { return url.href; }
    if (type === "pr" && (
      host === "github.com" && /^\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/pull\/\d+\/?$/iu.test(path) ||
      host === "dev.azure.com" && /^\/[^/]+\/[^/]+\/_git\/[^/]+\/pullrequest\/\d+\/?$/iu.test(path) ||
      /^[a-z0-9-]+\.visualstudio\.com$/u.test(host) && /^\/[^/]+\/_git\/[^/]+\/pullrequest\/\d+\/?$/iu.test(path)
    )) { return url.href; }
  } catch { /* Invalid links are omitted. */ }
  return "";
}

export function relatedJobLinks(job) {
  const links = [];
  for (const item of [...(job.workItems ?? []), ...(job.workItem ? [job.workItem] : []), ...(job.bugs ?? [])]) {
    const url = safeJobLink(item.webUrl ?? item.url, "ado");
    if (url && !links.some((entry) => entry.url === url)) { links.push({ label: `Azure DevOps work item ${item.id}`, url }); }
  }
  for (const value of job.pullRequestLinks ?? []) {
    const url = safeJobLink(value, "pr");
    if (url && !links.some((entry) => entry.url === url)) { links.push({ label: "Pull request", url }); }
  }
  return links;
}

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) { value = (value >>> 1) ^ (0xedb88320 & -(value & 1)); }
  }
  return (value ^ 0xffffffff) >>> 0;
}

function header(size, write) {
  const bytes = new Uint8Array(size);
  write(new DataView(bytes.buffer));
  return bytes;
}

function zip(files, mimeType) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of files) {
    const filename = encoder.encode(name);
    const data = encoder.encode(content);
    const checksum = crc32(data);
    const local = header(30, (view) => {
      view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true);
      view.setUint16(6, 0x0800, true); view.setUint16(12, 0x21, true); view.setUint32(14, checksum, true);
      view.setUint32(18, data.length, true); view.setUint32(22, data.length, true);
      view.setUint16(26, filename.length, true);
    });
    const central = header(46, (view) => {
      view.setUint32(0, 0x02014b50, true); view.setUint16(4, 20, true); view.setUint16(6, 20, true);
      view.setUint16(8, 0x0800, true); view.setUint16(14, 0x21, true); view.setUint32(16, checksum, true);
      view.setUint32(20, data.length, true); view.setUint32(24, data.length, true);
      view.setUint16(28, filename.length, true); view.setUint32(42, offset, true);
    });
    parts.push(local, filename, data);
    directory.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const directoryLength = directory.reduce((total, entry) => total + entry.length, 0);
  const end = header(22, (view) => {
    view.setUint32(0, 0x06054b50, true); view.setUint16(8, files.length, true);
    view.setUint16(10, files.length, true); view.setUint32(12, directoryLength, true);
    view.setUint32(16, offset, true);
  });
  return new Blob([...parts, ...directory, end], { type: mimeType });
}

const relationships = (entries) =>
  `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.join("")}</Relationships>`;
const relationship = (id, type, target, external = false) =>
  `<Relationship Id="${id}" Type="${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ""}/>`;
const officeRelationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";

export function createJobWordDocument(job, stageNames, kind = "report") {
  const title = kind === "spec" ? "Technical specification draft" : "FixLab job report";
  const sections = jobSummarySections(job, stageNames);
  const links = relatedJobLinks(job);
  const paragraph = (text, bold = false) =>
    `<w:p><w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
  const paragraphs = [
    paragraph(title, true),
    paragraph("Draft from recorded job evidence only. Missing analysis, requirements, file-level changes, steps, and expected results must be supplied or reviewed by a person."),
    ...(kind === "spec" ? [
      paragraph("Requirements and acceptance criteria", true),
      paragraph("Review the recorded request below; detailed acceptance criteria were not independently generated."),
      paragraph("Implementation design", true),
      paragraph("Review the recorded diagnosis and changes below. Design details not recorded in the job require author input.")
    ] : []),
    ...sections.flatMap((section) => [paragraph(section.heading, true), ...section.lines.map((line) => paragraph(line))]),
    paragraph("Related links", true),
    ...(links.length ? links.map((link, index) =>
      `<w:p><w:hyperlink r:id="rId${index + 1}"><w:r><w:t>${escapeXml(`${link.label}: ${link.url}`)}</w:t></w:r></w:hyperlink></w:p>`)
      : [paragraph("No work-item or pull-request links were recorded.")]),
    paragraph("Detailed code diffs and complete historical logs are not stored in this report. Use the linked pull request and available retained logs for details.")
  ];
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${paragraphs.join("")}<w:sectPr/></w:body></w:document>`;
  return zip([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ["_rels/.rels", relationships([relationship("rId1", `${officeRelationship}officeDocument`, "word/document.xml")])],
    ["word/document.xml", document],
    ["word/_rels/document.xml.rels", relationships(links.map((link, index) =>
      relationship(`rId${index + 1}`, `${officeRelationship}hyperlink`, link.url, true)))]
  ], "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
}

export function createTestCaseWorkbook(job) {
  const links = relatedJobLinks(job);
  const rows = [
    ["Test case", "Scenario", "Preconditions", "Steps", "Expected result", "Recorded evidence", "Status", "Work item", "Pull request"],
    ["1", job.testEvidence?.reported ? summaryText(job.testEvidence.scenario) : "No scenario recorded",
      "Not recorded - add before execution", "Not recorded - add before execution",
      "Not recorded - add before execution", summaryText(job.stages?.["live-test"]?.message),
      "Draft - review; not a test result",
      links.find((entry) => entry.label.startsWith("Azure"))?.url ?? "",
      links.find((entry) => entry.label === "Pull request")?.url ?? ""]
  ];
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((row, index) => `<row r="${index + 1}">${row.map((value, column) => `<c r="${String.fromCharCode(65 + column)}${index + 1}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`;
  return zip([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ["_rels/.rels", relationships([relationship("rId1", `${officeRelationship}officeDocument`, "xl/workbook.xml")])],
    ["xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Test case draft" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", relationships([relationship("rId1", `${officeRelationship}worksheet`, "worksheets/sheet1.xml")])],
    ["xl/worksheets/sheet1.xml", sheet]
  ], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}
