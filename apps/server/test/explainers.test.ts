import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { linkEnvironment } from "@sigo/relay/server";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { openDatabase } from "../src/database.ts";
import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

const base = "/v1/explainers";
const publication = z.object({ id: z.uuid(), version: z.number() });
const firstHtml = "<!doctype html><h1>Replica design</h1>";
const secondHtml = "<!doctype html><h1>Revised replica design</h1>";
const sourceNote = "Based on the sync contract. Offline conflicts are outside this explanation.";
let service: TestService | undefined;

afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

it("publishes immutable versions and keeps another Account's reads indistinguishable from missing", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const other = await createTestAccount(d1);
  const authorization = (sessionToken: string) => ({ Authorization: `Bearer ${sessionToken}` });
  const publish = (html: string, id?: string) =>
    service!.fetch(base, {
      method: "POST",
      headers: { ...authorization(owner.sessionToken), "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Replica design", html, sourceNote, ...(id ? { id } : {}) }),
    });

  const firstResponse = await publish(firstHtml);
  expect(firstResponse.status).toBe(201);
  const first = publication.parse(await firstResponse.json());
  expect(first.version).toBe(1);

  const secondResponse = await publish(secondHtml, first.id);
  expect(secondResponse.status).toBe(201);
  expect(publication.parse(await secondResponse.json())).toEqual({ id: first.id, version: 2 });

  const ownerList = await service.fetch(base, { headers: authorization(owner.sessionToken) });
  expect(ownerList.status).toBe(200);
  expect(await ownerList.json()).toMatchObject({
    items: [{ id: first.id, version: 2, title: "Replica design" }],
    bytes: 84,
  });
  const otherList = await service.fetch(base, { headers: authorization(other.sessionToken) });
  expect(await otherList.json()).toEqual({ items: [], bytes: 0 });

  for (const [version, html] of [
    [1, firstHtml],
    [2, secondHtml],
  ] as const) {
    const path = `${base}/${first.id}/versions/${version}`;
    const read = await service.fetch(path, { headers: authorization(owner.sessionToken) });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ id: first.id, version, html, sourceNote });
    const foreign = await service.fetch(path, { headers: authorization(other.sessionToken) });
    const missing = await service.fetch(
      `${base}/00000000-0000-4000-8000-000000000000/versions/${version}`,
      {
        headers: authorization(other.sessionToken),
      },
    );
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).toBe(await missing.text());
  }
});

it("reuses a file within the same conversation and scopes the mapping to the Account", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const other = await createTestAccount(d1);
  const origin = {
    environmentId: randomUUID(),
    terminal: { coreId: "core-1", address: "t1" },
    conversation: { agent: "codex", id: "conversation-1" },
    repository: { root: "/checkout", commit: "a".repeat(40) },
  };
  expect(
    await linkEnvironment(openDatabase(d1), {
      environmentId: origin.environmentId,
      accountId: owner.accountId,
      publicKey: "explainer-publication-test",
      origin: { kind: "cloud" },
    }),
  ).toBe("linked");
  const fileKey = "b".repeat(64);
  const publish = (
    sessionToken: string,
    input: {
      origin?: typeof origin | Partial<typeof origin>;
      fileKey?: string;
      publishId?: string;
      id?: string;
    },
  ) =>
    service!.fetch(base, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Same title", html: firstHtml, sourceNote, ...input }),
    });
  const send = async (input: Parameters<typeof publish>[1], token = owner.sessionToken) => {
    const response = await publish(token, input);
    expect(response.status).toBe(201);
    return publication.parse(await response.json());
  };

  const publishId = randomUUID();
  const first = await send({ origin, fileKey, publishId });
  expect(await send({ origin, fileKey, publishId })).toEqual(first);
  expect(await send({ origin, fileKey })).toEqual({ id: first.id, version: 2 });

  const ownerHeaders = { Authorization: `Bearer ${owner.sessionToken}` };
  const current = await service.fetch(base, { headers: ownerHeaders });
  expect(await current.json()).toMatchObject({
    items: [
      {
        id: first.id,
        version: 2,
        publicationTerminal: {
          environmentId: origin.environmentId,
          coreId: "core-1",
          address: "t1",
        },
      },
    ],
  });
  const restored = await service.fetch(`${base}/${first.id}/versions/1/restore`, {
    method: "POST",
    headers: { ...ownerHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ latestVersion: 2 }),
  });
  expect(restored.status).toBe(201);
  const restoredList = await service.fetch(base, { headers: ownerHeaders });
  expect(await restoredList.text()).not.toContain("publicationTerminal");

  const differentFile = await send({ origin, fileKey: "c".repeat(64) });
  const differentConversation = await send({
    origin: { ...origin, conversation: { agent: "codex", id: "conversation-2" } },
    fileKey,
  });
  const unknownOrigin = { environmentId: origin.environmentId, repository: origin.repository };
  const unknown = await send({ origin: unknownOrigin });
  const unknownAgain = await send({ origin: unknownOrigin });
  const foreign = await send({ origin, fileKey }, other.sessionToken);
  const foreignAgain = await send({ origin, fileKey }, other.sessionToken);
  const foreignVersion = await service.fetch(`${base}/${foreign.id}/versions/1`, {
    headers: { Authorization: `Bearer ${other.sessionToken}` },
  });
  const ownerVersion = z.object({ origin: z.unknown() });
  expect(ownerVersion.parse(await foreignVersion.json()).origin).toEqual({
    repository: origin.repository,
  });
  expect(
    new Set(
      [
        first,
        differentFile,
        differentConversation,
        unknown,
        unknownAgain,
        foreign,
        foreignAgain,
      ].map(({ id }) => id),
    ).size,
  ).toBe(7);

  expect(await send({ id: differentFile.id, origin, fileKey })).toEqual({
    id: differentFile.id,
    version: 2,
  });
  expect(await send({ origin, fileKey })).toEqual({ id: differentFile.id, version: 3 });

  const conflict = await publish(owner.sessionToken, {
    origin,
    fileKey: "c".repeat(64),
    publishId,
  });
  expect(conflict.status).toBe(409);
  const versionPath = `${base}/${first.id}/versions/1`;
  const read = (token: string) =>
    service!.fetch(versionPath, { headers: { Authorization: `Bearer ${token}` } });
  expect(await (await read(owner.sessionToken)).json()).toMatchObject({ origin, sourceNote });
  expect((await read(other.sessionToken)).status).toBe(404);
  expect((await publish(other.sessionToken, { id: first.id, origin, fileKey })).status).toBe(404);
  await d1
    .prepare("UPDATE environment_links SET unlinking = 1 WHERE environment_id = ?")
    .bind(origin.environmentId)
    .run();
  expect(await send({ origin, fileKey, publishId })).toEqual(first);
  const unlinked = await send({ origin, fileKey });
  expect(unlinked.id).not.toBe(differentFile.id);
  expect(unlinked.version).toBe(1);
});

it("refuses a missing source note, oversized UTF-8 HTML and external resources by name", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const owner = await createTestAccount(await service.d1());
  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    "Content-Type": "application/json",
  };
  const publish = (input: { html: string; sourceNote?: string }) =>
    service!.fetch(base, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Example", ...input }),
    });

  const missing = await publish({ html: firstHtml, sourceNote: "   " });
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({ code: "SOURCE_NOTE_REQUIRED" });

  for (const html of [
    '<img src="https://assets.test/example.png">',
    '<template><svg><use href="https://assets.test/example.png#figure"></use></svg></template>',
    '<style>div { background: image-set("https://assets.test/example.png" 1x) }</style>',
  ]) {
    const external = await publish({ html, sourceNote });
    expect(external.status).toBe(400);
    expect(await external.json()).toMatchObject({
      code: "EXTERNAL_RESOURCE",
      message: expect.stringContaining("https://assets.test/example.png"),
    });
  }
  const large = await publish({ html: "界".repeat(5_592_406), sourceNote });
  expect(large.status).toBe(413);
  expect(await large.json()).toMatchObject({ code: "HTML_TOO_LARGE" });

  const embedded = await publish({
    html: '<style>div { background: url(data:image/png;base64,AA==) }</style><a href="https://docs.test/">Read more</a>',
    sourceNote,
  });
  expect(embedded.status).toBe(201);
});

it("admits only authenticated Accounts to the Explainer live stream", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const owner = await createTestAccount(await service.d1());
  const path = `${base}/sync`;
  const auth = { Authorization: `Bearer ${owner.sessionToken}` };
  const denied = await service.dispatchApi(path, { headers: { Upgrade: "websocket" } });
  expect(denied.status).toBe(401);
  const wrongOrigin = await service.dispatchApi(path, {
    headers: { ...auth, Upgrade: "websocket", Origin: "https://unrelated.test" },
  });
  expect(wrongOrigin.status).toBe(403);
  const connected = await service.dispatchApi(path, {
    headers: { ...auth, Upgrade: "websocket", Origin: service.webOrigin },
  });
  expect(connected.status).toBe(101);
  connected.webSocket?.accept();
  connected.webSocket?.close();
});

it("keeps failed writes out of usage and applies retries and parallel versions consistently", async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-explainer-publish-"));
  try {
    service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" }, persistRoot });
    const owner = await createTestAccount(await service.d1());
    const headers = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const publish = (publishId: string, html: string, id?: string) =>
      service!.fetch(base, {
        method: "POST",
        headers,
        body: JSON.stringify({ id, publishId, html, title: "Retry", sourceNote }),
      });

    const initialId = randomUUID();
    await service.reconfigure({ explainerContentUnavailable: true });
    const failed = await publish(initialId, firstHtml);
    expect(failed.status).toBe(503);
    const empty = await service.fetch(base, { headers });
    expect(await empty.json()).toEqual({ items: [], bytes: 0 });

    await service.reconfigure({ explainerContentUnavailable: false });
    const [first, duplicate] = await Promise.all([
      publish(initialId, firstHtml),
      publish(initialId, firstHtml),
    ]);
    expect(first.status).toBe(201);
    expect(duplicate.status).toBe(201);
    const firstBody: unknown = await first.json();
    expect(firstBody).toMatchObject({ version: 1, thumbnail: 0 });
    expect(await duplicate.json()).toEqual(firstBody);
    const original = publication.parse(firstBody);
    const conflict = await publish(initialId, secondHtml);
    expect(conflict.status).toBe(409);

    const concurrent = await Promise.all([
      publish(randomUUID(), secondHtml, original.id),
      publish(randomUUID(), secondHtml, original.id),
    ]);
    const versions = await Promise.all(
      concurrent.map(async (response) => publication.parse(await response.json()).version),
    );
    expect(versions.toSorted((a, b) => a - b)).toEqual([2, 3]);
    await service.restart();
    const list = await service.fetch(base, { headers });
    expect(await list.json()).toMatchObject({
      items: [{ id: original.id, version: 3 }],
      bytes: 130,
    });
  } finally {
    await service?.dispose();
    service = undefined;
    rmSync(persistRoot, { recursive: true, force: true });
  }
});

it("enables Explainers by default when SIGO_EXPLAINERS_ENABLED is unset", async () => {
  service = await startService();
  const owner = await createTestAccount(await service.d1());
  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    "Content-Type": "application/json",
  };
  expect((await service.fetch(`${base}/availability`, { headers })).status).toBe(204);
  const created = await service.fetch(base, {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Default enabled", html: firstHtml, sourceNote }),
  });
  expect(created.status).toBe(201);
  const { id } = publication.parse(await created.json());
  const listed = await service.fetch(base, { headers });
  expect(listed.status).toBe(200);
  expect(await listed.json()).toMatchObject({
    items: [{ id, version: 1, title: "Default enabled" }],
  });
});

it("hides every Explainer endpoint when SIGO_EXPLAINERS_ENABLED is set to false", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "false" } });
  const owner = await createTestAccount(await service.d1());
  const headers = { Authorization: `Bearer ${owner.sessionToken}` };
  for (const path of ["", "/availability", "/00000000-0000-4000-8000-000000000000/versions/1"]) {
    expect((await service.fetch(base + path, { headers })).status).toBe(404);
  }
  expect((await service.fetch(base, { method: "POST", headers })).status).toBe(404);
  expect(
    (await service.dispatchApi(base + "/sync", { headers: { ...headers, Upgrade: "websocket" } }))
      .status,
  ).toBe(404);
});

it("deletes all stored versions through the Account deletion path", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    "Content-Type": "application/json",
    Origin: service.webOrigin,
  };
  const response = await service.fetch(base, {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Example", html: firstHtml, sourceNote }),
  });
  expect(response.status).toBe(201);
  const published = publication.parse(await response.json());
  const content = await service.miniflare.getR2Bucket("EXPLAINER_CONTENT", "sigo-server");
  expect((await content.list({ prefix: `${owner.accountId}/` })).objects).toHaveLength(1);

  const deleted = await service.fetch("/api/auth/delete-user", {
    method: "POST",
    headers,
    body: "{}",
  });
  expect(deleted.status).toBe(200);
  expect((await content.list({ prefix: `${owner.accountId}/` })).objects).toEqual([]);
  const version = await service.fetch(`${base}/${published.id}/versions/1`, { headers });
  expect(version.status).toBe(401);
});

it("lists version reasons and restores an earlier version as a new immutable version", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const owner = await createTestAccount(await service.d1());
  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    "Content-Type": "application/json",
  };
  const publish = (html: string, id?: string, reason?: string) =>
    service!.fetch(base, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Replica design", html, sourceNote, id, reason }),
    });
  const first = publication.parse(await (await publish(firstHtml)).json());
  await publish(secondHtml, first.id, "Explain reconnection");
  const path = `${base}/${first.id}`;
  const history = () => service!.fetch(`${path}/history`, { headers });
  expect(await (await history()).json()).toMatchObject({
    hidden: 0,
    days: 7,
    versions: [
      { version: 2, reason: "Explain reconnection", publishedAt: expect.any(Number) },
      { version: 1, reason: "First publication", publishedAt: expect.any(Number) },
    ],
  });
  const restore = () =>
    service!.fetch(`${path}/versions/1/restore`, {
      method: "POST",
      headers,
      body: JSON.stringify({ latestVersion: 2 }),
    });
  const restored = await restore();
  expect(restored.status).toBe(201);
  expect(await restored.json()).toEqual({ id: first.id, version: 3 });
  expect((await restore()).status).toBe(409);
  expect(await (await history()).json()).toMatchObject({
    versions: [{ version: 3, reason: "Restored from v1" }, { version: 2 }, { version: 1 }],
  });
  for (const [version, html] of [
    [1, firstHtml],
    [2, secondHtml],
    [3, firstHtml],
  ] as const) {
    const result = await service.fetch(`${path}/versions/${version}`, { headers });
    expect(await result.json()).toMatchObject({ version, html, sourceNote });
  }
});

it("hides a deleted Explainer and recovers the same versions for its owner", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const stranger = await createTestAccount(d1);
  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    "Content-Type": "application/json",
  };
  const publish = (id?: string) =>
    service!.fetch(base, {
      method: "POST",
      headers,
      body: JSON.stringify({ id, title: "Layer lifecycle", html: firstHtml, sourceNote }),
    });
  const { id } = publication.parse(await (await publish()).json());
  const path = `${base}/${id}`;
  const removed = await service.fetch(path, { method: "DELETE", headers });
  expect(removed.status).toBe(200);
  const { deletedAt } = z.object({ deletedAt: z.number() }).parse(await removed.json());
  const restore = (token: string, timestamp: number) =>
    service!.fetch(`${path}/restore`, {
      method: "POST",
      headers: { ...headers, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ deletedAt: timestamp }),
    });
  expect((await service.fetch(`${path}/history`, { headers })).status).toBe(404);
  expect((await service.fetch(`${path}/versions/1`, { headers })).status).toBe(404);
  expect((await publish(id)).status).toBe(404);
  expect(await (await service.fetch(base, { headers })).json()).toMatchObject({ items: [] });
  expect((await restore(stranger.sessionToken, deletedAt)).status).toBe(404);
  expect((await restore(owner.sessionToken, deletedAt - 1)).status).toBe(409);
  expect((await restore(owner.sessionToken, deletedAt)).status).toBe(200);
  expect(await (await service.fetch(`${path}/versions/1`, { headers })).json()).toMatchObject({
    id,
    version: 1,
    html: firstHtml,
  });
});

it("records reopening independently of version publication", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const owner = await createTestAccount(await service.d1());
  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    "Content-Type": "application/json",
  };
  const created = await service.fetch(base, {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Activity", html: firstHtml, sourceNote }),
  });
  const { id } = publication.parse(await created.json());
  const opened = await service.fetch(`${base}/${id}/open`, { method: "POST", headers });
  expect(opened.status).toBe(200);
  const item = z.object({ updatedAt: z.number(), lastUsedAt: z.number() });
  const activity = item.parse(await opened.json());
  expect(activity.lastUsedAt).toBeGreaterThan(activity.updatedAt);
  const list = await service.fetch(base, { headers });
  expect(await list.json()).toMatchObject({ items: [{ id, version: 1, ...activity }] });
});

it("searches the latest private title and body including Chinese when preview rendering is unavailable", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const owner = await createTestAccount(d1);
  const stranger = await createTestAccount(d1);
  const headers = {
    Authorization: `Bearer ${owner.sessionToken}`,
    "Content-Type": "application/json",
  };
  const publish = (title: string, html: string, id?: string) =>
    service!.fetch(base, {
      method: "POST",
      headers,
      body: JSON.stringify({ id, title, html, sourceNote }),
    });
  const search = async (q: string, token = owner.sessionToken) => {
    const reply = await service!.fetch(`${base}/search?q=${encodeURIComponent(q)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(reply.status).toBe(200);
    return reply.json();
  };

  const firstReply = await publish("系统架构", "<p>离线同步</p><script>hiddenmarker</script>");
  expect(firstReply.status).toBe(201);
  const first = publication.parse(await firstReply.json());
  expect(await search("架构")).toMatchObject({ hits: [{ ...first, title: "系统架构" }] });
  expect(await search("同步")).toMatchObject({ hits: [{ ...first, match: "同步" }] });
  expect(await search("hiddenmarker")).toEqual({ hits: [] });
  expect(await search("同步", stranger.sessionToken)).toEqual({ hits: [] });
  expect(
    (await service.fetch(`${base}/${first.id}/versions/1/thumbnail`, { headers })).status,
  ).toBe(404);
  expect((await publish("系统架构", "<p>重试策略</p>", first.id)).status).toBe(201);
  expect(await search("同步")).toEqual({ hits: [] });
  expect(await search("策略")).toMatchObject({
    hits: [{ id: first.id, version: 2, match: "策略" }],
  });
});
