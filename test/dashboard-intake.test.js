import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildAdoTestFile } from "../dashboard/public/test-specifications.js";
import {
  createAzureDevOpsLoader,
  MAX_SCREENSHOT_BYTES,
  MAX_SCREENSHOT_TOTAL_BYTES,
  MAX_SCREENSHOTS,
  parseAzureDevOpsWorkItem,
  parseAzureDevOpsTestSource,
  pruneArtifactDirectories,
  removeArtifactDirectory,
  resolveArtifactRoot,
  sanitizeAzureDevOpsHtml,
  storeScreenshots
} from "../dashboard/intake.js";

const png = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
]);

function screenshot(overrides = {}) {
  return {
    name: "evidence.png",
    mimeType: "image/png",
    base64: png.toString("base64"),
    ...overrides
  };
}

test("parses Azure DevOps URL and ID profile fallback", () => {
  assert.deepEqual(
    parseAzureDevOpsWorkItem(
      "https://dev.azure.com/example-org/Example%20Project/_workitems/edit/123"
    ),
    {
      organization: "example-org",
      project: "Example Project",
      id: 123
    }
  );
  assert.deepEqual(
    parseAzureDevOpsWorkItem("456", {
      azureDevOps: {
        organization: "profile-org",
        project: "Profile Project"
      }
    }),
    {
      organization: "profile-org",
      project: "Profile Project",
      id: 456
    }
  );
  assert.throws(
    () => parseAzureDevOpsWorkItem("456", {}),
    /azureDevOps\.organization/
  );
  assert.throws(
    () => parseAzureDevOpsWorkItem("https://example.com/item/1"),
    /dev\.azure\.com/
  );
});

test("ADO test sources accept both host formats and reject invalid sources before authentication", async () => {
  for (const source of [
    "https://dev.azure.com/example-org/Example%20Project/_testPlans/execute?planId=10&suiteId=20",
    "https://example-org.visualstudio.com/Example%20Project/_testPlans/define?planId=10&suiteId=20",
    "https://example-org.visualstudio.com/DefaultCollection/Example%20Project/_testPlans/define?planId=10&suiteId=20"
  ]) {
    const target = parseAzureDevOpsTestSource(source);
    assert.equal(target.kind, "suite");
    assert.equal(target.planId, 10);
    assert.equal(target.suiteId, 20);
    assert.equal(target.project, "Example Project");
  }
  assert.equal(parseAzureDevOpsTestSource("https://example-org.visualstudio.com/Project/_workitems/edit/42").id, 42);
  assert.equal(parseAzureDevOpsTestSource("42", {
    azureDevOps: { organization: "example-org", project: "Project" }
  }).kind, "test-case");
  const loader = createAzureDevOpsLoader({
    tokenProvider: () => assert.fail("invalid URLs must fail before reading authentication")
  });
  for (const source of [
    "https://example.com/Project/_workitems/edit/42",
    "https://example-org.visualstudio.com.evil.example/Project/_workitems/edit/42",
    "http://example-org.visualstudio.com/Project/_workitems/edit/42",
    "https://user:password@dev.azure.com/example/Project/_workitems/edit/42",
    "https://dev.azure.com:8443/example/Project/_workitems/edit/42",
    "https://dev.azure.com/example/Project/_testPlans/define?planId=10",
    "https://dev.azure.com/example/Project/_testPlans/define?planId=10&suiteId=0",
    "https://dev.azure.com/example/Project/_testPlans/define?planId=10&suiteId=99999999999999999"
  ]) {
    await assert.rejects(loader.loadTestCases({ source }));
  }
});

test("ADO test imports reuse one sign-in, paginate and deduplicate suites, and preserve structured and shared steps", async () => {
  let tokenCalls = 0;
  const requests = [];
  const step = '<step id="1"><parameterizedString>&lt;div&gt;Choose @Product&lt;/div&gt;</parameterizedString><parameterizedString>&lt;p&gt;Product is selected&lt;/p&gt;</parameterizedString></step>';
  const loader = createAzureDevOpsLoader({
    tokenProvider: () => { tokenCalls += 1; return "private-ado-token"; },
    requestJson: async (url, token, options) => {
      requests.push(url);
      assert.equal(token, "private-ado-token");
      if (url.includes("/testplan/")) {
        assert.equal(new URL(url).searchParams.get("isRecursive"), "true");
        const secondPage = new URL(url).searchParams.has("continuationToken");
        options.onHeaders(secondPage ? {} : { "x-ms-continuationtoken": "page + two" });
        if (secondPage) {
          assert.equal(new URL(url).searchParams.get("continuationToken"), "page + two");
        }
        return { value: (secondPage ? [11, 12] : [11, 11]).map((id) => ({ workItem: { id } })) };
      }
      const id = Number(/workitems\/(\d+)/iu.exec(url)?.[1]);
      return {
        fields: {
          "System.WorkItemType": id === 99 ? "Shared Steps" : id === 88 ? "Shared Parameter" : "Test Case",
          "System.Title": id === 99 ? "Shared setup" : `Case ${id}`,
          "Microsoft.VSTS.TCM.Steps": id === 99
            ? `<steps>${step}</steps>`
            : `<steps>${step}<compref id="2" ref="99" /></steps>`,
          "Microsoft.VSTS.TCM.Parameters": id === 88
            ? "<parameterSet><paramData>Shared synthetic dataset</paramData></parameterSet>"
            : '<parameters><param name="Product" /></parameters>',
          "Microsoft.VSTS.TCM.LocalDataSource": "<NewDataSet><Table><Product>Synthetic</Product></Table></NewDataSet>"
        },
        relations: [11, 12].includes(id)
          ? [{ rel: "Microsoft.VSTS.TestCase.SharedParameterReferencedBy-Reverse",
            url: "https://dev.azure.com/example/project-guid/_apis/wit/workItems/88" }]
          : []
      };
    }
  });
  const result = await loader.loadTestCases({
    source: "https://example.visualstudio.com/Project/_testPlans/define?planId=10&suiteId=20"
  });
  assert.equal(tokenCalls, 1);
  assert.deepEqual(result.cases.map((item) => item.id), [11, 12]);
  assert.equal(requests.filter((url) => url.includes("/workitems/99?")).length, 1);
  assert.equal(requests.filter((url) => url.includes("/workitems/88?")).length, 1);
  assert.match(result.cases[0].content, /Action: Choose @Product\nExpected: Product is selected/);
  assert.match(result.cases[0].content, /Shared steps #99: Shared setup/);
  assert.match(result.cases[0].content, /<Product>Synthetic<\/Product>/);
  assert.doesNotMatch(result.cases[0].content, /&lt;|<div>|<p>/);
  assert.doesNotMatch(JSON.stringify(result), /private-ado-token/);
  const file = buildAdoTestFile(result.cases, result.references);
  assert.equal(file.content.split("Shared synthetic dataset").length - 1, 1);
  assert.throws(() => buildAdoTestFile(result.cases), /missing shared definition/);
});

test("ADO test imports fail explicitly on oversize, incomplete and unsafe specifications", async () => {
  const source = "https://dev.azure.com/example/Project/_testPlans/define?planId=10&suiteId=20";
  const step = "<step><parameterizedString>Open</parameterizedString><parameterizedString>Visible</parameterizedString></step>";
  for (const scenario of [
    { list: [], error: /No test cases/ },
    { list: Array.from({ length: 21 }, (_, index) => index + 1), error: /smaller child suite/ },
    { type: "Bug", error: /not a Test Case/ },
    { xml: '<!DOCTYPE steps [<!ENTITY x "value">]><steps />', error: /document types/ },
    { xml: "<steps><unknown>Unreadable</unknown></steps>", error: /no readable steps/ },
    { xml: '<steps><compref ref="1" /></steps>', type: "Test Case", sharedCycle: true, error: /cyclic/ },
    { xml: `<steps>${step.repeat(501)}</steps>`, error: /500-step/ },
    { parameters: "x".repeat(65537), error: /bounded XML/ },
    { description: "Bearer abcdefghijklmnopqrstuvwxyz", error: /sensitive authentication/ },
    { sharedParameters: true, error: /same organization/ }
  ]) {
    const loader = createAzureDevOpsLoader({
      tokenProvider: () => "bounded-token",
      requestJson: async (url) => {
        if (url.includes("/testplan/")) {
          return { value: (scenario.list ?? [42]).map((id) => ({ workItem: { id } })) };
        }
        return {
          fields: {
            "System.WorkItemType": url.includes("/workitems/1?") ? "Shared Steps" : scenario.type ?? "Test Case",
            "System.Title": "Case",
            "System.Description": scenario.description ?? "",
            "Microsoft.VSTS.TCM.Steps": scenario.xml ?? `<steps>${step}</steps>`,
            "Microsoft.VSTS.TCM.Parameters": scenario.parameters ?? ""
          },
          relations: scenario.sharedParameters ? [{
            rel: "Microsoft.VSTS.TestCase.SharedParameterReferencedBy",
            url: "https://dev.azure.com/other-organization/Project/_apis/wit/workItems/88"
          }] : []
        };
      }
    });
    await assert.rejects(loader.loadTestCases({ source }), scenario.error);
  }
  const failingLoader = createAzureDevOpsLoader({
    tokenProvider: () => "confidential-test-token",
    requestJson: async () => { throw new Error("ADO denied confidential-test-token"); }
  });
  await assert.rejects(failingLoader.loadTestCases({ source }), (error) => {
    assert.doesNotMatch(error.message, /confidential-test-token/);
    assert.match(error.message, /\[REDACTED\]/);
    return true;
  });
});

test("ADO test imports support individual cases and direct suites without silently accepting endless pagination", async () => {
  const urls = [];
  const loader = createAzureDevOpsLoader({
    tokenProvider: () => "one-token",
    requestJson: async (url, token, options) => {
      urls.push(url);
      if (url.includes("/testplan/")) {
        assert.equal(new URL(url).searchParams.get("isRecursive"), "false");
        options.onHeaders({ "x-ms-continuationtoken": "repeated" });
        return { value: [{ workItem: { id: 42 } }] };
      }
      return { fields: { "System.WorkItemType": "Test Case", "System.Title": "Description-only case" } };
    }
  });
  const result = await loader.loadTestCases({ source: "https://example.visualstudio.com/Project/_workitems/edit/42" });
  assert.equal(result.cases[0].id, 42);
  assert.equal(urls.length, 1);
  assert.match(result.warnings[0], /no structured steps/);
  await assert.rejects(loader.loadTestCases({
    source: "https://example.visualstudio.com/Project/_testPlans/define?planId=10&suiteId=20",
    includeChildSuites: false
  }), /pagination/);
});

test("sanitizes Azure DevOps HTML into readable text", () => {
  const result = sanitizeAzureDevOpsHtml(
    "<p>First &amp; second</p><ul><li>Step &#49;</li></ul><script>bad()</script>"
  );

  assert.equal(result, "First & second\n- Step 1");
});

test("Azure DevOps loader returns safe fields without exposing tokens", async () => {
  const token = "sensitive-access-token";
  let authorizationToken;
  const loader = createAzureDevOpsLoader({
    tokenProvider: () => token,
    requestJson: async (url, suppliedToken) => {
      authorizationToken = suppliedToken;
      assert.match(url, /profile-org\/Profile%20Project/);
      if (url.includes("/comments?")) {
        return {
          comments: [
            {
              createdBy: { displayName: "<b>Reviewer</b>" },
              createdDate: "2026-03-09T10:00:00Z",
              text: "<p>Newest &amp; useful</p>"
            },
            {
              isDeleted: true,
              createdBy: { displayName: "Deleted" },
              text: "Do not include"
            }
          ]
        };
      }
      return {
        id: 42,
        fields: {
          "System.Id": 42,
          "System.Title": "<b>Broken save</b>",
          "System.Description": "<p>Save &amp; continue fails.</p>",
          "Microsoft.VSTS.TCM.ReproSteps": "<ol><li>Open</li></ol>",
          "Microsoft.VSTS.Common.AcceptanceCriteria": "<p>Save succeeds.</p>",
          "System.State": "Active",
          "System.WorkItemType": "Bug"
        },
        _links: {
          html: {
            href: "https://dev.azure.com/profile-org/Profile%20Project/_workitems/edit/42"
          }
        }
      };
    }
  });

  const item = await loader({
    workItem: "42",
    profile: {
      azureDevOps: {
        organization: "profile-org",
        project: "Profile Project"
      }
    }
  });

  assert.equal(authorizationToken, token);
  assert.equal(item.title, "Broken save");
  assert.equal(item.description, "Save & continue fails.");
  assert.equal(item.reproduction, "- Open");
  assert.equal(item.acceptanceCriteria, "Save succeeds.");
  assert.deepEqual(item.comments, [
    {
      author: "Reviewer",
      createdAt: "2026-03-09T10:00:00Z",
      text: "Newest & useful"
    }
  ]);
  assert.equal(item.commentsWarning, "");

  const failingLoader = createAzureDevOpsLoader({
    tokenProvider: () => token,
    requestJson: async () => {
      throw new Error(`request failed with Bearer ${token}`);
    }
  });
  await assert.rejects(
    failingLoader({
      workItem: "42",
      profile: {
        azureDevOps: {
          organization: "profile-org",
          project: "Profile Project"
        }
      }
    }),
    (error) => {
      assert.doesNotMatch(error.message, new RegExp(token));
      assert.match(error.message, /\[REDACTED\]/);
      return true;
    }
  );
});

test("Azure DevOps batch loader authenticates once and loads unique bugs concurrently", async () => {
  let tokenCalls = 0;
  const requestedUrls = [];
  const loader = createAzureDevOpsLoader({
    tokenProvider: () => {
      tokenCalls += 1;
      return "batch-token";
    },
    requestJson: async (url) => {
      const id = Number(url.match(/workitems\/(\d+)/i)?.[1]);
      requestedUrls.push(url);
      if (url.includes("/comments?")) {
        return { comments: [] };
      }
      return {
        id,
        fields: {
          "System.Id": id,
          "System.Title": `Bug ${id}`,
          "System.State": "Active",
          "System.WorkItemType": "Bug"
        }
      };
    }
  });

  const workItems = await loader.loadMany({
    workItems: ["101", "202", "303"],
    profile: {
      azureDevOps: {
        organization: "profile-org",
        project: "Profile Project"
      }
    }
  });

  assert.equal(tokenCalls, 1);
  assert.equal(requestedUrls.length, 6);
  assert.deepEqual(
    requestedUrls
      .map((url) => Number(url.match(/workitems\/(\d+)/i)?.[1]))
      .filter((id, index, values) => values.indexOf(id) === index)
      .sort((left, right) => left - right),
    [
    101,
    202,
    303
    ]
  );
  assert.deepEqual(
    workItems.map((item) => item.title),
    ["Bug 101", "Bug 202", "Bug 303"]
  );
});

test("Azure DevOps loader bounds comments and reports comment-only failures", async () => {
  const comments = Array.from({ length: 25 }, (_, index) => ({
    createdBy: { displayName: `Author ${index}` },
    createdDate: `2026-03-09T10:${String(index).padStart(2, "0")}:00Z`,
    text: `<p>${"x".repeat(2100)} ${index}</p>`
  }));
  const loader = createAzureDevOpsLoader({
    tokenProvider: () => "comment-token",
    requestJson: async (url, token) => {
      assert.equal(token, "comment-token");
      if (url.includes("/comments?")) {
        return { comments };
      }
      return {
        id: 91,
        fields: {
          "System.Id": 91,
          "System.Title": "Commented bug"
        }
      };
    }
  });
  const profile = {
    azureDevOps: {
      organization: "profile-org",
      project: "Profile Project"
    }
  };
  const item = await loader({ workItem: "91", profile });
  assert.equal(item.comments.length, 20);
  assert.equal(item.comments[0].text.length, 2000);

  const warningLoader = createAzureDevOpsLoader({
    tokenProvider: () => "secret-comment-token",
    requestJson: async (url) => {
      if (url.includes("/comments?")) {
        throw new Error("failed with secret-comment-token");
      }
      return {
        id: 92,
        fields: {
          "System.Id": 92,
          "System.Title": "Accessible bug"
        }
      };
    }
  });
  const warningItem = await warningLoader({
    workItem: "92",
    profile
  });
  assert.deepEqual(warningItem.comments, []);
  assert.match(warningItem.commentsWarning, /could not be loaded/);
  assert.doesNotMatch(
    warningItem.commentsWarning,
    /secret-comment-token/
  );
});

test("Azure DevOps loader includes bounded attached and embedded images", async () => {
  const requestedImages = [];
  const loader = createAzureDevOpsLoader({
    tokenProvider: () => "image-token",
    requestJson: async (url) => {
      if (url.includes("/comments?")) {
        return {
          comments: [
            {
              text:
                '<p>Inline</p><img src="https://dev.azure.com/profile-org/Profile%20Project/_apis/wit/attachments/inline?fileName=inline.png&amp;download=true">'
            }
          ]
        };
      }
      return {
        id: 93,
        fields: {
          "System.Id": 93,
          "System.Title": "Bug with images"
        },
        relations: [
          {
            rel: "AttachedFile",
            url:
              "https://dev.azure.com/profile-org/Profile%20Project/_apis/wit/attachments/attached",
            attributes: { name: "evidence.png" }
          },
          {
            rel: "AttachedFile",
            url:
              "https://dev.azure.com/profile-org/Profile%20Project/_apis/wit/attachments/ignored",
            attributes: { name: "notes.txt" }
          }
        ]
      };
    },
    requestBuffer: async (url, token) => {
      assert.equal(token, "image-token");
      requestedImages.push(url);
      return { buffer: png, contentType: "image/png" };
    }
  });

  const item = await loader({
    workItem: "93",
    profile: {
      azureDevOps: {
        organization: "profile-org",
        project: "Profile Project"
      }
    }
  });

  assert.equal(requestedImages.length, 2);
  assert.deepEqual(
    item.screenshots.map(({ name, mimeType, base64 }) => ({
      name,
      mimeType,
      bytes: Buffer.from(base64, "base64").length
    })),
    [
      { name: "93-evidence.png", mimeType: "image/png", bytes: 8 },
      { name: "93-inline.png", mimeType: "image/png", bytes: 8 }
    ]
  );
  assert.equal(item.imagesWarning, "");
});

test("prunes expired job evidence without removing fresh evidence or unrelated folders", () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-evidence-pruning-"));
  const root = resolveArtifactRoot(repository);
  const oldInput = join(root, "11111111-1111-4111-8111-111111111111");
  const oldEvidence = join(root, "evidence", "11111111-1111-4111-8111-111111111111");
  const freshEvidence = join(root, "evidence", "22222222-2222-4222-8222-222222222222");
  const unrelated = join(root, "evidence", "not-a-job");
  try {
    for (const directory of [oldInput, oldEvidence, freshEvidence, unrelated]) {
      mkdirSync(directory, { recursive: true });
    }
    const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    for (const directory of [oldInput, oldEvidence, unrelated]) {
      utimesSync(directory, expired, expired);
    }
    pruneArtifactDirectories(repository);
    assert.equal(existsSync(oldInput), false);
    assert.equal(existsSync(oldEvidence), false);
    assert.equal(existsSync(freshEvidence), true);
    assert.equal(existsSync(unrelated), true);
  } finally {
    removeArtifactDirectory(root);
    rmSync(repository, { recursive: true, force: true });
  }
});

test("stores generated screenshot files and rejects unsafe uploads", () => {
  const repository = mkdtempSync(join(tmpdir(), "fixlab-artifacts-"));
  let stored;

  try {
    stored = storeScreenshots({
      repository,
      jobId: "1234567890123-abcdef",
      screenshots: [screenshot()]
    });
    assert.equal(stored.files.length, 1);
    assert.equal(stored.files[0].name, "evidence.png");
    assert.equal(existsSync(stored.files[0].path), true);
    assert.doesNotMatch(stored.files[0].path, /evidence\.png$/);

    assert.throws(
      () =>
        storeScreenshots({
          repository,
          jobId: "1234567890124-abcdef",
          screenshots: [screenshot({ name: "..\\secret.png" })]
        }),
      /paths or traversal/
    );
    assert.throws(
      () =>
        storeScreenshots({
          repository,
          jobId: "1234567890125-abcdef",
          screenshots: [screenshot({ mimeType: "text/plain" })]
        }),
      /PNG, JPEG, or WebP/
    );
    assert.throws(
      () =>
        storeScreenshots({
          repository,
          jobId: "1234567890126-abcdef",
          screenshots: [screenshot({ base64: "not base64!" })]
        }),
      /valid base64/
    );
    assert.throws(
      () =>
        storeScreenshots({
          repository,
          jobId: "1234567890127-abcdef",
          screenshots: [screenshot({ base64: Buffer.from("fake").toString("base64") })]
        }),
      /does not match/
    );
    assert.throws(
      () =>
        storeScreenshots({
          repository,
          jobId: "1234567890128-abcdef",
          screenshots: Array.from(
            { length: MAX_SCREENSHOTS + 1 },
            () => screenshot()
          )
        }),
      /at most/
    );
    const oversized = Buffer.concat([
      png,
      Buffer.alloc(MAX_SCREENSHOT_BYTES - png.length + 1)
    ]);
    assert.throws(
      () =>
        storeScreenshots({
          repository,
          jobId: "1234567890129-abcdef",
          screenshots: [
            screenshot({ base64: oversized.toString("base64") })
          ]
        }),
      /at most/
    );
    const totalChunk = Buffer.concat([
      png,
      Buffer.alloc(Math.floor(MAX_SCREENSHOT_TOTAL_BYTES / 5) - png.length + 1)
    ]);
    assert.throws(
      () =>
        storeScreenshots({
          repository,
          jobId: "1234567890130-abcdef",
          screenshots: Array.from({ length: 5 }, (_, index) =>
            screenshot({
              name: `evidence-${index}.png`,
              base64: totalChunk.toString("base64")
            })
          )
        }),
      /total at most/
    );
  } finally {
    removeArtifactDirectory(stored?.directory);
    rmSync(repository, { recursive: true, force: true });
  }
});
