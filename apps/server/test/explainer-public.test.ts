import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { signEnvRequest } from "./cloud-environment-helpers.ts";
import { createEnvironment, link } from "./environments.ts";
import { created } from "./personal-access-tokens.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

const basePath = "/v1/explainers";
const publicOrigin = "https://pages.sigo.sh";
let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
});

it("blocks Sigo tokens and credentials in rendered inline text and SVG images", async () => {
  service = await startService({
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: publicOrigin,
    },
  });
  const account = await createTestAccount(await service.d1());
  const post = (path: string, input: unknown) =>
    service!.fetch(basePath + path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        Origin: "https://web.test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });

  const pat = ["sigo", "pat", "S".repeat(36)].join("_");
  const inlinePrefix = ["ghp", "B".repeat(15)].join("_") + "_";
  const inlineSuffix = "C".repeat(20);
  const svgToken = ["ghp", "D".repeat(36)].join("_");
  const svgData = btoa(`<svg xmlns="http://www.w3.org/2000/svg"><text>${svgToken}</text></svg>`);
  const cases = [
    { html: `<p>${pat}</p>`, omitted: [pat] },
    {
      html: `<p>Keep this text <span>${inlinePrefix}</span><!-- join --><strong>${inlineSuffix}</strong>.</p>`,
      omitted: [inlinePrefix, inlineSuffix],
    },
    {
      html: `<svg><text x="2" y="16">${svgToken}</text></svg>`,
      omitted: [svgToken],
      marker: /data-sigo-finding="1"[^]*?<\/mark><svg>/,
    },
    {
      html: `<img src="data:image/svg+xml;charset=utf-8;base64,${svgData}">`,
      omitted: [svgData],
    },
  ];
  for (const { html, omitted, marker } of cases) {
    const publication = await post("", { title: "Sensitive draft", html, sourceNote: "Source." });
    expect(publication.status).toBe(201);
    const { id } = z.object({ id: z.uuid() }).parse(await publication.json());
    const path = `/${id}/public-link`;
    const response = await post(path, { action: "review", author: false });
    expect(response.status).toBe(200);
    const review = z
      .object({
        token: z.uuid(),
        html: z.string(),
        blocked: z.boolean(),
      })
      .parse(await response.json());
    expect(review.blocked).toBe(true);
    for (const value of omitted) expect(review.html.includes(value)).toBe(false);
    expect(review.html).toMatch(marker ?? /data-sigo-finding="1"/);
    expect(review.html).not.toContain("Other findings");
    expect((await post(path, { action: "approve", version: 1, token: review.token })).status).toBe(
      422,
    );
  }
});

it("shows inline edits and page styling changes in the public review comparison", async () => {
  service = await startService({
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: publicOrigin,
    },
  });
  const account = await createTestAccount(await service.d1());
  const post = (path: string, input: unknown) =>
    service!.fetch(basePath + path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        Origin: "https://web.test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });
  const draft = {
    title: "Style comparison",
    html: "<style>main{color:black}</style><main><i>Old</i></main>",
    sourceNote: "Source.",
  };
  const { id } = z.object({ id: z.uuid() }).parse(await (await post("", draft)).json());
  const path = `/${id}/public-link`;
  const { token } = z
    .object({ token: z.uuid() })
    .parse(await (await post(path, { action: "review", author: false })).json());
  expect((await post(path, { action: "approve", token, version: 1 })).status).toBe(200);
  const comparisonSchema = z.object({
    comparison: z.object({ modified: z.number(), html: z.string() }),
  });
  for (const [html, changes, shown] of [
    [draft.html.replace("black", "white"), 1, "color:white"],
    [draft.html.replace("<main>", '<main style="color:blue">'), 1, "color:blue"],
    [draft.html.replace("Old", "New"), 1, "New"],
  ] as const) {
    expect((await post("", { ...draft, id, html })).status).toBe(201);
    const response = await post(path, { action: "review", author: false });
    const { comparison } = comparisonSchema.parse(await response.json());
    expect(comparison.modified).toBe(changes);
    expect(comparison.html).toContain(shown);
    expect(comparison.html).toContain('data-sigo-change-kind="modified"');
  }
});

it("requires review of the current version before making an Explainer public", async () => {
  service = await startService({
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
    },
  });
  const account = await createTestAccount(await service.d1());
  const headers = {
    Authorization: `Bearer ${account.sessionToken}`,
    Origin: "https://web.test",
    "Content-Type": "application/json",
  };
  function post(path: string, payload: unknown) {
    return service!.fetch(`/v1/explainers${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
  }
  const credential = ["ghp", "A".repeat(36)].join("_");
  const encodedCredential = credential.replace("_", "&#95;");
  const apiKey = ["sk", "live", "D".repeat(32)].join("_");
  const privateKey = [
    ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
    "generated-test-key-data",
    ["-----END", "PRIVATE KEY-----"].join(" "),
  ].join("\n");
  const blockedPublication = await post("", {
    title: "Sensitive draft",
    html: `<!-- ${credential} --><script>const example = "${credential}"</script>
      <details><summary>Details</summary><p data-credential="${apiKey}">${encodedCredential}</p></details>
      <template><pre>${privateKey}</pre></template>`,
    sourceNote: "Based on the published source.",
  });
  expect(blockedPublication.status).toBe(201);
  const blocked = z.object({ id: z.uuid() }).parse(await blockedPublication.json());
  const blockedPath = `/${blocked.id}/public-link`;
  const blockedReview = await post(blockedPath, { action: "review", author: false });
  const blockedPayload = await blockedReview.text();
  for (const value of [credential, apiKey, "generated-test-key-data"]) {
    expect(blockedPayload.includes(value)).toBe(false);
  }
  const blockedToken = z
    .object({
      token: z.uuid(),
      findings: z.array(z.object({ blocking: z.boolean(), kind: z.string() })),
    })
    .parse(JSON.parse(blockedPayload));
  expect(blockedToken.findings.filter(({ blocking }) => blocking).map(({ kind }) => kind)).toEqual(
    expect.arrayContaining(["access-token", "api-key", "private-key"]),
  );
  expect(blockedToken.findings.filter(({ kind }) => kind === "access-token")).toHaveLength(3);
  const rejected = await post(blockedPath, {
    action: "approve",
    version: 1,
    token: blockedToken.token,
  });
  expect(rejected.status).toBe(422);
  expect(await rejected.text()).not.toContain(credential);

  const input = {
    title: "Replica design",
    html: "<details><summary>Details</summary><p>Immutable version</p></details>",
    sourceNote: "Based on the published source.",
    origin: { repository: { root: "/private-checkout", commit: "a".repeat(40) } },
  };
  const published = await post("", input);
  const { id } = z.object({ id: z.uuid() }).parse(await published.json());
  const path = `/${id}/public-link`;
  const token = await created(service, account.sessionToken, { name: "Agent", expiresInDays: 7 });
  const patReview = await service.fetch(`${basePath}${path}`, {
    method: "POST",
    headers: { ...headers, Authorization: `Bearer ${token.token}` },
    body: JSON.stringify({ action: "review", author: false }),
  });
  expect(patReview.status).toBe(403);
  const publicOriginAttempt = await service.fetch(`${basePath}${path}`, {
    method: "POST",
    headers: { ...headers, Origin: "https://pages.sigo.sh" },
    body: JSON.stringify({ action: "review", author: false }),
  });
  expect(publicOriginAttempt.status).toBe(403);
  const reviewResponse = await post(path, { action: "review", author: false });
  expect(reviewResponse.status).toBe(200);
  const review = z
    .object({ token: z.uuid(), version: z.number(), html: z.string() })
    .parse(await reviewResponse.json());
  expect(review.html).toContain("<details open>");
  expect(review.version).toBe(1);
  expect((await post("", { ...input, id })).status).toBe(201);
  expect((await post(path, { action: "approve", version: 1, token: review.token })).status).toBe(
    409,
  );
  const publicWorker = await service.miniflare.getWorker("sigo-explainer-public");
  const publicPage = (slug: string, resource = "") =>
    publicWorker.fetch(`${publicOrigin}/e/${slug}${resource}`);
  const linkSchema = z.object({ slug: z.uuid(), version: z.number() });
  async function approve(version: number, author = false) {
    const response = await post(path, { action: "review", author });
    const reviewed = z
      .object({ token: z.uuid(), version: z.number() })
      .parse(await response.json());
    expect(reviewed.version).toBe(version);
    const approved = await post(path, { action: "approve", ...reviewed });
    expect(approved.status).toBe(200);
    return linkSchema.parse(await approved.json());
  }
  const v2 = await approve(2);
  expect(v2.version).toBe(2);
  expect(v2.slug).not.toBe(id);
  const page = await publicPage(v2.slug);
  expect(page.status).toBe(200);
  expect(page.headers.get("Cache-Control")).toBe("no-store");
  expect(page.headers.get("X-Robots-Tag")).toContain("noindex");
  expect(await page.text()).not.toContain(account.name);
  expect((await publicPage(id)).status).toBe(404);
  const direct = await publicPage(v2.slug, "/content/2");
  expect(direct.headers.get("Content-Security-Policy")).toContain("sandbox allow-scripts");
  const content = await direct.text();
  expect(content).toContain("Immutable version");
  expect(content).not.toContain("Based on the published source.");
  expect(content).not.toContain("/private-checkout");
  await post("", {
    ...input,
    id,
    html: `<p>Changed version</p><p>Owner: Jane Doe at jane@example.com</p>
      <p>relay.corp.internal, /home/demo/reader</p><style>.off{display:none}</style><p class="off">Hidden note</p>`,
  });
  const uncertain = await post(path, { action: "review", author: true });
  expect(await uncertain.json()).toMatchObject({
    blocked: false,
    findings: expect.arrayContaining(
      ["email", "internal-host", "local-path", "person-name", "hidden-text"].map((kind) =>
        expect.objectContaining({ kind, blocking: false }),
      ),
    ),
    comparison: expect.objectContaining({ version: 2 }),
  });
  expect(await (await publicPage(v2.slug, "/content/2")).text()).toContain("Immutable version");
  const v3 = await approve(3, true);
  expect(v3.slug).toBe(v2.slug);
  expect(await (await publicPage(v3.slug)).text()).toContain(`By ${account.name}`);
  expect((await publicPage(v3.slug, "/content/2")).status).toBe(404);
  expect(await (await publicPage(v3.slug, "/content/3")).text()).toContain("Changed version");

  const bucket = await service.miniflare.getR2Bucket(
    "EXPLAINER_PUBLIC_CONTENT",
    "sigo-explainer-public",
  );
  const storedCopy = z
    .record(z.string(), z.unknown())
    .parse(await (await bucket.get(v3.slug))?.json());
  await bucket.put(v3.slug, JSON.stringify({ ...storedCopy, thumbnail: "AQID" }));
  expect((await publicPage(v3.slug, "/thumbnail/3")).status).toBe(404);
  expect(await (await publicPage(v3.slug)).text()).not.toContain("og:image");

  await bucket.put(v3.slug, JSON.stringify({ ...storedCopy, html: "<p>Unreviewed copy</p>" }));
  expect((await post(path, { action: "reset", ...v3 })).status).toBe(409);
  await bucket.put(v3.slug, JSON.stringify({ ...storedCopy, thumbnail: "AQID" }));

  const rotated = linkSchema.parse(await (await post(path, { action: "reset", ...v3 })).json());
  expect(rotated.slug).not.toBe(v3.slug);
  expect(rotated.version).toBe(v3.version);
  const rotatedCopy = await (await bucket.get(rotated.slug))?.json();
  expect(rotatedCopy).toMatchObject({ html: storedCopy.html });
  expect(rotatedCopy).not.toHaveProperty("thumbnail");
  expect((await publicPage(v3.slug, "/content/3")).status).toBe(404);
  expect(await (await publicPage(v3.slug)).text()).toContain("This link is turned off");
  expect(await (await publicPage(rotated.slug, "/content/3")).text()).toContain("Changed version");
  expect((await post(path, { action: "off", ...rotated })).status).toBe(200);
  const stopped = await publicPage(rotated.slug);
  expect(stopped.status).toBe(404);
  expect(await stopped.text()).not.toContain(input.title);

  const reopened = await approve(3);
  expect(reopened.slug).toBe(rotated.slug);
  const deleted = await service.fetch(`${basePath}/${id}`, { method: "DELETE", headers });
  expect(deleted.status).toBe(200);
  expect((await publicPage(reopened.slug, "/content/3")).status).toBe(404);
  const { deletedAt } = z.object({ deletedAt: z.number() }).parse(await deleted.json());
  const recovered = await post(`/${id}/restore`, { deletedAt });
  expect(recovered.status).toBe(200);
  expect((await publicPage(reopened.slug)).status).toBe(404);
  const restoredState = await service.fetch(`${basePath}${path}`, { headers });
  expect(await restoredState.json()).toMatchObject({ link: null });
});

it("keeps public approval and the separate public reader disabled by default", async () => {
  service = await startService({
    bindings: {
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: publicOrigin,
    },
  });
  const account = await createTestAccount(await service.d1());
  const headers = {
    Authorization: `Bearer ${account.sessionToken}`,
    Origin: "https://web.test",
    "Content-Type": "application/json",
  };
  const title = "An approved public title";
  const publication = await service.fetch(basePath, {
    method: "POST",
    headers,
    body: JSON.stringify({ title, html: "<p>Example</p>", sourceNote: "Based on the source." }),
  });
  expect(publication.status).toBe(201);
  const { id } = z.object({ id: z.uuid() }).parse(await publication.json());
  const review = await service.fetch(`${basePath}/${id}/public-link`, {
    method: "POST",
    headers,
    body: JSON.stringify({ action: "review", author: false }),
  });
  expect(review.status).toBe(404);

  const slug = crypto.randomUUID();
  const bucket = await service.miniflare.getR2Bucket(
    "EXPLAINER_PUBLIC_CONTENT",
    "sigo-explainer-public",
  );
  await bucket.put(
    slug,
    JSON.stringify({
      title,
      version: 1,
      html: "<p>Example</p>",
      publishedAt: Date.now(),
      byline: null,
    }),
  );
  const worker = await service.miniflare.getWorker("sigo-explainer-public");
  const response = await worker.fetch(`${publicOrigin}/e/${slug}`);
  expect(response.status).toBe(404);
  const body = await response.text();
  expect(body).toContain("This link is turned off");
  expect(body).not.toContain(title);
});

it("disables public links independently via SIGO_PUBLIC_EXPLAINERS_ENABLED while private and Workspace Explainers stay enabled", async () => {
  service = await startService({
    bindings: {
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "false",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: publicOrigin,
    },
  });
  const d1 = await service.d1();
  const owner = await createTestAccount(d1, { name: "Owner" });
  const member = await createTestAccount(d1, { name: "Member" });
  const workspaceId = crypto.randomUUID();
  await seedWorkspaces(d1, owner, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(d1, workspaceId, member, { role: "member", invitedBy: owner });
  const computer = createEnvironment();
  expect((await link(service, owner, computer)).status).toBe(200);

  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    Origin: "https://web.test",
    "Content-Type": "application/json",
  };
  const title = "Private and Workspace still active";
  const createdExplainer = await service.fetch(basePath, {
    method: "POST",
    headers,
    body: JSON.stringify({ title, html: "<p>Architecture notes</p>", sourceNote: "Verified." }),
  });
  expect(createdExplainer.status).toBe(201);
  const { id } = z.object({ id: z.uuid() }).parse(await createdExplainer.json());

  // Workspace sharing keeps working while public links are killed.
  const shared = await service.fetch(`${basePath}/${id}/share`, {
    method: "POST",
    headers,
    body: JSON.stringify({ workspaceId }),
  });
  expect(shared.status).toBe(200);
  const { entryId } = z.object({ entryId: z.uuid() }).parse(await shared.json());
  const memberRead = await service.fetch(`${basePath}/shared/${workspaceId}/${entryId}`, {
    headers: { Authorization: `Bearer ${member.sessionToken}`, Origin: "https://web.test" },
  });
  expect(memberRead.status).toBe(200);

  // Public link review and native agent public request fail closed with 404.
  const review = await service.fetch(`${basePath}/${id}/public-link`, {
    method: "POST",
    headers,
    body: JSON.stringify({ action: "review", author: false }),
  });
  expect(review.status).toBe(404);
  const nativePath = `${basePath}/native/${computer.id}`;
  const nativeInput = {
    action: "public",
    id,
    version: 1,
    requestId: crypto.randomUUID(),
    actor: {
      environmentId: computer.id,
      coreId: "core-1",
      address: "t1",
      agent: "codex",
    },
  };
  const nativePublic = await service.fetch(nativePath, {
    method: "POST",
    headers: {
      Authorization: signEnvRequest(computer, "POST", nativePath, JSON.stringify(nativeInput)),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(nativeInput),
  });
  expect(nativePublic.status).toBe(404);

  // Public reader returns 404 "This link is turned off".
  const slug = crypto.randomUUID();
  const bucket = await service.miniflare.getR2Bucket(
    "EXPLAINER_PUBLIC_CONTENT",
    "sigo-explainer-public",
  );
  await bucket.put(
    slug,
    JSON.stringify({
      title,
      version: 1,
      html: "<p>Architecture notes</p>",
      publishedAt: Date.now(),
      byline: null,
      projection: crypto.randomUUID(),
      removalKey: "a".repeat(64),
    }),
  );
  const worker = await service.miniflare.getWorker("sigo-explainer-public");
  const publicResponse = await worker.fetch(`${publicOrigin}/e/${slug}`);
  expect(publicResponse.status).toBe(404);
  const publicBody = await publicResponse.text();
  expect(publicBody).toContain("This link is turned off");
  expect(publicBody).not.toContain(title);
});

it("keeps report intake available when Explainers is default-on and returns unavailable when disabled", async () => {
  // First verify report intake succeeds with SIGO_EXPLAINERS_ENABLED unset (default on).
  service = await startService({
    bindings: {
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: publicOrigin,
    },
  });
  const owner = await createTestAccount(await service.d1());
  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    Origin: "https://web.test",
    "Content-Type": "application/json",
  };
  const createdExplainer = await service.fetch(basePath, {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Reportable", html: "<p>Public</p>", sourceNote: "Source." }),
  });
  expect(createdExplainer.status).toBe(201);
  const { id } = z.object({ id: z.uuid() }).parse(await createdExplainer.json());
  const review = z.object({ token: z.uuid(), version: z.number() }).parse(
    await (
      await service.fetch(`${basePath}/${id}/public-link`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "review", author: false }),
      })
    ).json(),
  );
  const { slug } = z.object({ slug: z.uuid() }).parse(
    await (
      await service.fetch(`${basePath}/${id}/public-link`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "approve", ...review }),
      })
    ).json(),
  );
  const worker = await service.miniflare.getWorker("sigo-explainer-public");
  const pageHtml = await (await worker.fetch(`${publicOrigin}/e/${slug}`)).text();
  const reportHref = /href="([^"]+)"[^>]*>Report<\/a>/.exec(pageHtml)?.[1];
  expect(reportHref).toBeTruthy();
  const reportPage = await (
    await worker.fetch(new URL(reportHref!, `${publicOrigin}/e/${slug}`))
  ).text();
  const projection = /name="projection" value="([^"]+)"/.exec(reportPage)?.[1];
  expect(projection).toBeTruthy();
  const submitted = await worker.fetch(`${publicOrigin}/e/${slug}`, {
    method: "POST",
    headers: {
      Origin: publicOrigin,
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": "198.51.100.10",
    },
    body: new URLSearchParams({
      projection: projection!,
      reason: "privacy",
      details: "",
    }).toString(),
  });
  expect(submitted.status).toBe(200);
  await service.dispose();

  // When SIGO_EXPLAINERS_ENABLED is "false", ExplainerReportIntake fails closed with "unavailable" (503).
  service = await startService({
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "false",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: publicOrigin,
    },
  });
  const disabledBucket = await service.miniflare.getR2Bucket(
    "EXPLAINER_PUBLIC_CONTENT",
    "sigo-explainer-public",
  );
  const testSlug = crypto.randomUUID();
  const testProjection = crypto.randomUUID();
  await disabledBucket.put(
    testSlug,
    JSON.stringify({
      title: "Killed",
      version: 1,
      html: "<p>Public</p>",
      publishedAt: Date.now(),
      byline: null,
      projection: testProjection,
      removalKey: "b".repeat(64),
    }),
  );
  const disabledWorker = await service.miniflare.getWorker("sigo-explainer-public");
  const rejected = await disabledWorker.fetch(`${publicOrigin}/e/${testSlug}`, {
    method: "POST",
    headers: {
      Origin: publicOrigin,
      "Content-Type": "application/x-www-form-urlencoded",
      "CF-Connecting-IP": "198.51.100.11",
    },
    body: new URLSearchParams({
      projection: testProjection,
      reason: "privacy",
      details: "",
    }).toString(),
  });
  expect(rejected.status).toBe(503);
});
