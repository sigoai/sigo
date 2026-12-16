import { randomUUID } from "node:crypto";

import { explainerOriginSchema } from "@sigo/explainers/contract";
import { expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { startService } from "./service.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

it("preserves literal source filenames and accepts older publications without a source list", () => {
  const repository = { root: "/checkout", commit: "a".repeat(40) };
  expect(explainerOriginSchema.parse({ repository })).toEqual({ repository });
  const origin = {
    repository: {
      ...repository,
      identity: "b".repeat(64),
      sourceFiles: ["some path/[literal]*.rs", "src/変更.ts"],
    },
  };
  expect(explainerOriginSchema.parse(origin)).toEqual(origin);
});

it("stores the latest successful owner comparison for one immutable version", async () => {
  const publicOrigin = "https://pages.sigo.sh";
  const service = await startService({
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: publicOrigin,
    },
  });
  try {
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const other = await createTestAccount(d1);
    const headers = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const repository = {
      root: "/checkout",
      commit: "a".repeat(40),
      sourceFiles: ["src/one", "src/two"],
    };
    const first = await service.fetch("/v1/explainers", {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: "Sources",
        html: "<h1>One</h1>",
        sourceNote: "Context",
        origin: { repository },
      }),
    });
    expect(first.status).toBe(201);
    const { id } = z.object({ id: z.uuid() }).parse(await first.json());
    const path = `/v1/explainers/${id}/versions/1/source-comparison`;
    const second = await service.fetch("/v1/explainers", {
      method: "POST",
      headers,
      body: JSON.stringify({
        id,
        title: "Sources",
        html: "<h1>Two</h1>",
        sourceNote: "Context",
        origin: { repository },
      }),
    });
    expect(second.status).toBe(201);
    const comparedAt = Date.now() + 100;
    const comparison = {
      baselineCommit: repository.commit,
      branch: "main",
      comparedAt,
      targetCommit: "b".repeat(40),
      total: 2,
      changes: [{ path: "src/one", kind: "deleted", newPath: null, added: 0, removed: 4 }],
    };
    const write = (data: unknown) =>
      service.fetch(path, { method: "PUT", headers, body: JSON.stringify(data) });
    expect((await write(comparison)).status).toBe(200);
    expect((await write({ ...comparison, comparedAt: comparedAt - 5, changes: [] })).status).toBe(
      200,
    );
    expect(await (await service.fetch(path, { headers })).json()).toEqual({ comparison });
    expect(await (await service.fetch(path.replace("/1/", "/2/"), { headers })).json()).toEqual({
      comparison: null,
    });
    expect(
      (await service.fetch(path, { headers: { Authorization: `Bearer ${other.sessionToken}` } }))
        .status,
    ).toBe(404);

    const workspaceId = randomUUID();
    await seedWorkspaces(d1, owner, [{ id: workspaceId, name: "Sources", key: "SRC" }]);
    await addWorkspaceMember(d1, workspaceId, other, { role: "guest" });
    const share = await service.fetch(`/v1/explainers/${id}/share`, {
      method: "POST",
      headers,
      body: JSON.stringify({ workspaceId }),
    });
    expect(share.status).toBe(200);
    const { entryId } = z.object({ entryId: z.uuid() }).parse(await share.json());
    const shared = `/v1/explainers/shared/${workspaceId}/${entryId}`;
    const member = { Authorization: `Bearer ${other.sessionToken}` };
    const body = await (await service.fetch(`${shared}?version=1`, { headers: member })).json();
    expect(body).toMatchObject({ sourceChanged: 1, version: 1, latestVersion: 2 });
    expect(body).not.toHaveProperty("ownerExplainerId");
    expect(JSON.stringify(body)).not.toMatch(/src\/one|checkout|baselineCommit|comparison/);
    expect(
      await (
        await service.fetch(`${shared}?version=1&sourceComparison=1`, { headers: member })
      ).json(),
    ).toEqual({ changed: 1 });
    expect(
      await (
        await service.fetch(`${shared}?version=2&sourceComparison=1`, { headers: member })
      ).json(),
    ).toEqual({ changed: null });
    expect(await (await service.fetch(`${shared}?version=1`, { headers })).json()).toHaveProperty(
      "ownerExplainerId",
      id,
    );

    const latestComparison = await service.fetch(path.replace("/1/", "/2/"), {
      method: "PUT",
      headers,
      body: JSON.stringify({ ...comparison, comparedAt: Date.now() }),
    });
    expect(latestComparison.status).toBe(200);
    const publishPublic = (input: unknown) =>
      service.fetch(`/v1/explainers/${id}/public-link`, {
        method: "POST",
        headers: { ...headers, Origin: "https://web.test" },
        body: JSON.stringify(input),
      });
    const review = await publishPublic({ action: "review", author: false });
    expect(review.status).toBe(200);
    const { token } = z.object({ token: z.uuid() }).parse(await review.json());
    const approval = await publishPublic({ action: "approve", version: 2, token });
    expect(approval.status).toBe(200);
    const { slug } = z.object({ slug: z.string() }).parse(await approval.json());
    const worker = await service.miniflare.getWorker("sigo-explainer-public");
    const publicPage = await worker.fetch(`${publicOrigin}/e/${slug}`);
    expect(publicPage.status).toBe(200);
    const publicHtml = await publicPage.text();
    expect(publicHtml).not.toMatch(/src\/one|checkout|baselineCommit|source files changed/);
    const version = await service.fetch(`/v1/explainers/${id}/versions/2`, { headers });
    const { publishedAt } = z.object({ publishedAt: z.number() }).parse(await version.json());
    const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
    expect(publicHtml).toContain(`<span>${date.format(publishedAt)}</span>`);
  } finally {
    await service.dispose();
  }
});

it("enforces method and parameter validation for retained shared copy source comparisons", async () => {
  const service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  try {
    const d1 = await service.d1();
    const [owner, author, guest] = await Promise.all([
      createTestAccount(d1),
      createTestAccount(d1, { name: "Ana" }),
      createTestAccount(d1),
    ]);
    const workspaceId = randomUUID();
    await seedWorkspaces(d1, owner, [{ id: workspaceId, name: "Sources", key: "SRC" }]);
    await addWorkspaceMember(d1, workspaceId, author);
    await addWorkspaceMember(d1, workspaceId, guest, { role: "guest" });

    const authorHeaders = {
      Authorization: `Bearer ${author.sessionToken}`,
      "Content-Type": "application/json",
    };
    const published = await service.fetch("/v1/explainers", {
      method: "POST",
      headers: authorHeaders,
      body: JSON.stringify({
        title: "Retained Sources",
        html: "<h1>Retained</h1>",
        sourceNote: "Context",
        origin: {
          repository: {
            root: "/checkout",
            commit: "a".repeat(40),
            sourceFiles: ["src/one"],
          },
        },
      }),
    });
    expect(published.status).toBe(201);
    const { id } = z.object({ id: z.uuid() }).parse(await published.json());

    const sharedResp = await service.fetch(`/v1/explainers/${id}/share`, {
      method: "POST",
      headers: authorHeaders,
      body: JSON.stringify({ workspaceId }),
    });
    expect(sharedResp.status).toBe(200);
    const { entryId } = z.object({ entryId: z.uuid() }).parse(await sharedResp.json());

    const departed = await service.fetch(`/v1/workspaces/${workspaceId}/leave`, {
      method: "POST",
      headers: { Authorization: `Bearer ${author.sessionToken}` },
    });
    expect(departed.status).toBe(200);

    const shared = `/v1/explainers/shared/${workspaceId}/${entryId}`;
    const guestHeaders = { Authorization: `Bearer ${guest.sessionToken}` };
    const retained = await service.fetch(shared, { headers: guestHeaders });
    expect(retained.status).toBe(200);
    expect(await retained.json()).toMatchObject({ formerMember: true, version: 1 });

    const postResp = await service.fetch(`${shared}?version=1&sourceComparison=1`, {
      method: "POST",
      headers: guestHeaders,
    });
    expect(postResp.status).toBe(405);
    expect(await postResp.json()).toEqual({ code: "METHOD_NOT_ALLOWED" });

    const deleteResp = await service.fetch(`${shared}?version=1&sourceComparison=1`, {
      method: "DELETE",
      headers: guestHeaders,
    });
    expect(deleteResp.status).toBe(405);
    expect(await deleteResp.json()).toEqual({ code: "METHOD_NOT_ALLOWED" });

    const missingVersion = await service.fetch(`${shared}?sourceComparison=1`, {
      headers: guestHeaders,
    });
    expect(missingVersion.status).toBe(400);
    expect(await missingVersion.json()).toEqual({ code: "INVALID_REQUEST" });

    const invalidFlag = await service.fetch(`${shared}?version=1&sourceComparison=2`, {
      headers: guestHeaders,
    });
    expect(invalidFlag.status).toBe(400);
    expect(await invalidFlag.json()).toEqual({ code: "INVALID_REQUEST" });

    const invalidVersion = await service.fetch(`${shared}?version=0&sourceComparison=1`, {
      headers: guestHeaders,
    });
    expect(invalidVersion.status).toBe(400);
    expect(await invalidVersion.json()).toEqual({ code: "INVALID_VERSION" });

    const conflictingParams = await service.fetch(
      `${shared}?version=1&known=1&sourceComparison=1`,
      { headers: guestHeaders },
    );
    expect(conflictingParams.status).toBe(400);
    expect(await conflictingParams.json()).toEqual({ code: "INVALID_VERSION" });

    const unknownVersion = await service.fetch(`${shared}?version=2&sourceComparison=1`, {
      headers: guestHeaders,
    });
    expect(unknownVersion.status).toBe(404);
    expect(await unknownVersion.json()).toEqual({ code: "NOT_SHARED" });

    const validResp = await service.fetch(`${shared}?version=1&sourceComparison=1`, {
      headers: guestHeaders,
    });
    expect(validResp.status).toBe(200);
    expect(await validResp.json()).toEqual({ changed: null });

    const nonMemberResp = await service.fetch(`${shared}?version=1&sourceComparison=1`, {
      headers: { Authorization: `Bearer ${author.sessionToken}` },
    });
    expect(nonMemberResp.status).toBe(404);
  } finally {
    await service.dispose();
  }
});
