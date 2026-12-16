import { randomUUID } from "node:crypto";

import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import { CREATE_PROJECT_MUTATION } from "@sigo/workspaces/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

let service: TestService | undefined;
const base = "/v1/explainers";
const workspaceId = randomUUID();
const otherWorkspaceId = randomUUID();

afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function signedIn(account: TestAccount, path: string, input?: unknown) {
  return service!.fetch(base + path, {
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    },
    ...(input === undefined ? {} : { method: "POST", body: JSON.stringify(input) }),
  });
}

async function publish(account: TestAccount, title: string, id?: string) {
  const response = await signedIn(account, "", {
    id,
    title,
    html: `<h1>${title}</h1>`,
    sourceNote: "The owner's private source note",
    origin: { repository: { root: "/private-checkout", commit: "a".repeat(40) } },
  });
  expect(response.status).toBe(201);
  return z.object({ id: z.uuid() }).parse(await response.json()).id;
}

function workspaceClient(account: TestAccount) {
  return createWorkspaceHttpClient({
    serviceOrigin: service!.origin.href,
    workspaceId,
    getToken: () => account.sessionToken,
    fetch: async (input) => {
      const request = input instanceof Request ? input : new Request(input);
      const url = new URL(request.url);
      return service!.fetch(url.pathname + url.search, {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      });
    },
  });
}

it("shares the live version with Workspace members and Guests until the Workspace Owner or author removes it", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const [owner, author, guest, outsider] = await Promise.all([
    createTestAccount(d1),
    createTestAccount(d1),
    createTestAccount(d1),
    createTestAccount(d1),
  ]);
  await seedWorkspaces(d1, owner, [
    { id: workspaceId, name: "Payments", key: "PAY" },
    { id: otherWorkspaceId, name: "Other", key: "OTH" },
  ]);
  await addWorkspaceMember(d1, workspaceId, author);
  await addWorkspaceMember(d1, otherWorkspaceId, author);
  await addWorkspaceMember(d1, workspaceId, guest, { role: "guest" });
  const projectId = randomUUID();
  await workspaceClient(owner).mutate({
    mutationId: randomUUID(),
    type: CREATE_PROJECT_MUTATION,
    payload: {
      id: projectId,
      name: "Checkout",
      summary: "Checkout changes",
      status: "in_progress",
    },
  });
  const beforeShare = await workspaceClient(guest).pull({ sinceSeq: 0 });
  const environmentId = randomUUID();
  await d1
    .prepare(
      "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(environmentId, author.accountId, "explainer-sharing-test", "Private computer", Date.now())
    .run();
  const publication = await signedIn(author, "", {
    title: "Replica design",
    html: "<h1>Replica design</h1>",
    sourceNote: "The owner's private source note",
    origin: {
      environmentId,
      terminal: { coreId: "private-core", address: "t7" },
      conversation: { agent: "codex", id: "private-conversation" },
      repository: { root: "/private-checkout", commit: "a".repeat(40) },
    },
    fileKey: "b".repeat(64),
  });
  expect(publication.status).toBe(201);
  const { id } = z.object({ id: z.uuid() }).parse(await publication.json());
  expect(await (await signedIn(author, "")).text()).toContain(environmentId);
  const guestId = await publish(guest, "My page");
  expect((await signedIn(guest, `/${guestId}/share`, { workspaceId })).status).toBe(403);
  const share = await signedIn(author, `/${id}/share`, { workspaceId, projectId });
  expect(share.status).toBe(200);
  const { entryId } = z.object({ entryId: z.uuid() }).parse(await share.json());
  const path = `/shared/${workspaceId}/${entryId}`;
  const snapshot = await workspaceClient(guest).pull({ sinceSeq: 0 });
  const delta = await workspaceClient(guest).pull({ sinceSeq: beforeShare.seq });
  expect(snapshot.mode).toBe("snapshot");
  expect(delta.mode).toBe("delta");
  const rows =
    snapshot.mode === "snapshot"
      ? snapshot.collections.find(({ collection }) => collection === "explainerShares")?.items
      : undefined;
  const changes =
    delta.mode === "delta"
      ? delta.changes.filter(({ collection }) => collection === "explainerShares")
      : [];
  expect(rows).toEqual([
    {
      id: entryId,
      entryId,
      title: "Replica design",
      authorId: author.accountId,
      version: 1,
      projectId,
      updatedAt: expect.any(Number),
    },
  ]);
  expect(changes).toMatchObject([{ op: "upsert", entityId: entryId, payload: rows?.[0] }]);
  expect(JSON.stringify(rows)).not.toContain(id);
  expect(JSON.stringify(changes)).not.toContain(id);
  expect(JSON.stringify(changes)).not.toContain(environmentId);
  expect(await (await signedIn(guest, path)).text()).not.toContain(environmentId);
  expect((await signedIn(author, `/${id}/share`, { workspaceId: otherWorkspaceId })).status).toBe(
    409,
  );
  expect((await signedIn(outsider, path)).status).toBe(404);
  expect(await (await signedIn(author, "/shared")).json()).toEqual({ items: [] });
  expect(await (await signedIn(guest, "/shared")).json()).toMatchObject({
    items: [{ entryId, title: "Replica design", version: 1, authorName: expect.any(String) }],
  });

  const guestSearch = async (q: string) => {
    const reply = await signedIn(guest, `/search?q=${encodeURIComponent(q)}`);
    expect(reply.status).toBe(200);
    return reply.json();
  };
  const sharedHit = await guestSearch("Replica");
  expect(sharedHit).toMatchObject({ hits: [{ id: entryId, workspaceId, version: 1 }] });
  expect(JSON.stringify(sharedHit)).not.toContain(id);
  expect(await (await signedIn(outsider, "/search?q=Replica")).json()).toEqual({ hits: [] });
  expect((await signedIn(outsider, `${path}?version=1&thumbnail=desktop`)).status).toBe(404);

  await publish(author, "Revised design", id);
  expect(await guestSearch("Replica")).toEqual({ hits: [] });
  expect(await guestSearch("Revised")).toMatchObject({ hits: [{ id: entryId, version: 2 }] });
  const current = await signedIn(guest, path);
  expect(current.status).toBe(200);
  expect(current.headers.get("Cache-Control")).toBe("no-store");
  expect(await current.json()).toMatchObject({
    entryId,
    version: 2,
    html: "<h1>Revised design</h1>",
  });
  const guestVersion = await (await signedIn(guest, path)).text();
  expect(guestVersion).not.toContain("sourceNote");
  expect(guestVersion).not.toContain("/private-checkout");
  expect((await signedIn(guest, `/${id}/versions/2`)).status).toBe(404);
  expect(await (await signedIn(guest, `${path}?version=1`)).json()).toMatchObject({
    version: 1,
    latestVersion: 2,
    projectId,
  });

  expect((await signedIn(guest, path, {})).status).toBe(403);
  expect((await signedIn(owner, path, {})).status).toBe(204);
  expect(await guestSearch("Revised")).toEqual({ hits: [] });
  expect(await (await signedIn(guest, path)).json()).toEqual({ code: "NOT_SHARED" });
  expect((await signedIn(author, `/${id}/versions/2`)).status).toBe(200);

  const sharedAgain = await signedIn(author, `/${id}/share`, { workspaceId });
  const next = z.object({ entryId: z.uuid() }).parse(await sharedAgain.json());
  expect(next.entryId).not.toBe(entryId);
  await signedIn(author, `/${id}/share`, { workspaceId: null });
  expect((await signedIn(guest, `/shared/${workspaceId}/${next.entryId}`)).status).toBe(404);
  const ownerId = await publish(owner, "Owner's page");
  const ownerShare = await signedIn(owner, `/${ownerId}/share`, {
    workspaceId,
  });
  expect(ownerShare.status).toBe(200);
  const ownerEntry = z.object({ entryId: z.uuid() }).parse(await ownerShare.json());
  const ownerPath = `/shared/${workspaceId}/${ownerEntry.entryId}`;
  const deleted = await service.fetch(`${base}/${ownerId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${owner.sessionToken}` },
  });
  expect(deleted.status).toBe(200);
  const { deletedAt } = z.object({ deletedAt: z.number() }).parse(await deleted.json());
  expect((await signedIn(guest, ownerPath)).status).toBe(404);
  expect(await (await signedIn(owner, `/${ownerId}/share`)).json()).toBeNull();
  expect((await signedIn(owner, `/${ownerId}/restore`, { deletedAt })).status).toBe(200);
  expect((await signedIn(guest, ownerPath)).status).toBe(404);

  const newShare = await signedIn(owner, `/${ownerId}/share`, { workspaceId });
  const currentEntry = z.object({ entryId: z.uuid() }).parse(await newShare.json());
  const currentPath = `/shared/${workspaceId}/${currentEntry.entryId}`;
  expect((await signedIn(guest, currentPath)).status).toBe(200);
  await d1.batch([
    d1
      .prepare("DELETE FROM workspace_memberships WHERE workspace_id = ? AND account_id = ?")
      .bind(workspaceId, guest.accountId),
    d1
      .prepare("UPDATE workspaces SET roster_version = roster_version + 1 WHERE id = ?")
      .bind(workspaceId),
  ]);
  expect((await signedIn(guest, currentPath)).status).toBe(404);
  expect(await guestSearch("Owner")).toEqual({ hits: [] });
});

it("resolves Explainer mentions only for the current Account or an authorized Workspace entry", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const [author, reader, outsider] = await Promise.all([
    createTestAccount(d1),
    createTestAccount(d1),
    createTestAccount(d1),
  ]);
  await seedWorkspaces(d1, author, [
    { id: workspaceId, name: "Payments", key: "PAY" },
    { id: otherWorkspaceId, name: "Other", key: "OTH" },
  ]);
  await addWorkspaceMember(d1, workspaceId, reader);
  await addWorkspaceMember(d1, otherWorkspaceId, reader);
  const id = await publish(author, "Sensitive topology diagram");
  const scoped = `/mentions/${workspaceId}`;
  const path = `${scoped}/${id}`;
  expect((await signedIn(reader, path)).status).toBe(404);
  expect((await signedIn(outsider, path)).status).toBe(404);
  expect(await (await signedIn(reader, scoped)).json()).toEqual({ items: [] });
  expect(await (await signedIn(author, path)).json()).toMatchObject({
    items: [{ id, entryId: null, title: "Sensitive topology diagram", canShare: true }],
  });

  const share = await signedIn(author, `/${id}/share`, { workspaceId, ifUnshared: true });
  expect(share.status).toBe(200);
  const { entryId } = z.object({ entryId: z.uuid() }).parse(await share.json());
  expect((await signedIn(author, `/${id}/share`, { workspaceId, ifUnshared: true })).status).toBe(
    409,
  );
  expect((await signedIn(reader, `/mentions/${otherWorkspaceId}/${id}`)).status).toBe(404);
  expect((await signedIn(reader, `/mentions/${otherWorkspaceId}/${entryId}`)).status).toBe(404);
  const shared = await signedIn(reader, path);
  expect(shared.headers.get("Cache-Control")).toBe("no-store");
  const metadata: unknown = await shared.json();
  expect(metadata).toMatchObject({
    items: [
      { id: entryId, entryId, title: "Sensitive topology diagram", version: 1, canShare: false },
    ],
  });
  expect(JSON.stringify(metadata)).not.toContain(id);
  expect(JSON.stringify(metadata)).not.toContain("sourceNote");
  expect(JSON.stringify(metadata)).not.toContain("<h1>");
  expect(await (await signedIn(reader, `${scoped}/${entryId}`)).json()).toEqual(metadata);

  const thumbnailPath = `/shared/${workspaceId}/${entryId}?version=1&thumbnail=desktop`;
  expect((await signedIn(outsider, thumbnailPath)).status).toBe(404);

  await publish(author, "Current topology diagram", id);
  expect(await (await signedIn(reader, path)).json()).toMatchObject({
    items: [{ entryId, title: "Current topology diagram", version: 2 }],
  });
  await signedIn(author, `/${id}/share`, { workspaceId: null });
  expect((await signedIn(reader, path)).status).toBe(404);
  expect((await signedIn(reader, `${scoped}/${entryId}`)).status).toBe(404);
  expect(
    (await signedIn(reader, `/shared/${workspaceId}/${entryId}?version=2&thumbnail=desktop`))
      .status,
  ).toBe(404);
  expect((await signedIn(reader, thumbnailPath)).status).toBe(404);
  expect((await signedIn(author, path)).status).toBe(200);
});

it("lets Guests discuss a shared selection and restricts resolution and revoked reads", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const [owner, author, guest] = await Promise.all([
    createTestAccount(d1),
    createTestAccount(d1),
    createTestAccount(d1),
  ]);
  await seedWorkspaces(d1, owner, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(d1, workspaceId, author);
  await addWorkspaceMember(d1, workspaceId, guest, { role: "guest" });
  const id = await publish(author, "Payment design");
  const share = await signedIn(author, `/${id}/share`, { workspaceId });
  const { entryId } = z.object({ entryId: z.uuid() }).parse(await share.json());
  const path = `/shared/${workspaceId}/${entryId}/comments`;
  const threadId = randomUUID();
  const comment = {
    kind: "create",
    id: threadId,
    version: 1,
    anchor: {
      kind: "text",
      path: "h1:nth-of-type(1)",
      start: 0,
      end: 7,
      quote: "Payment",
      prefix: "",
      suffix: " design",
      uniqueAtCapture: true,
    },
    text: "How does a retry work?",
  };
  const before = await workspaceClient(guest).pull({ sinceSeq: 0 });
  expect((await signedIn(guest, path, comment)).status).toBe(204);
  expect((await signedIn(guest, path, comment)).status).toBe(204);
  expect((await signedIn(guest, path, { ...comment, text: "A conflicting retry" })).status).toBe(
    409,
  );
  const delta = await workspaceClient(guest).pull({ sinceSeq: before.seq });
  expect(delta).toMatchObject({ mode: "delta", changes: [{ entityId: entryId }] });
  expect(JSON.stringify(delta)).not.toContain(comment.text);
  expect(await (await signedIn(owner, path)).json()).toMatchObject({
    items: [
      { id: threadId, version: 1, anchor: comment.anchor, resolvedAt: null, canResolve: false },
    ],
  });
  expect(
    (
      await signedIn(guest, path, {
        kind: "reply",
        id: randomUUID(),
        threadId,
        text: "I can reproduce this.",
      })
    ).status,
  ).toBe(204);
  expect((await signedIn(owner, path, { kind: "resolve", threadId })).status).toBe(403);
  await publish(author, "A replacement", id);
  expect(await (await signedIn(author, path)).json()).toMatchObject({
    items: [
      {
        version: 1,
        anchor: { quote: "Payment" },
        resolvedAt: null,
        canResolve: true,
        messages: [{ text: comment.text }, { text: "I can reproduce this." }],
      },
    ],
  });
  expect((await signedIn(author, path, { kind: "resolve", threadId })).status).toBe(204);
  expect(await (await signedIn(guest, path)).json()).toMatchObject({
    items: [{ resolvedAt: expect.any(Number) }],
  });
  expect((await service.fetch(base + path)).status).toBe(401);
  await signedIn(author, `/${id}/share`, { workspaceId: null });
  expect((await signedIn(guest, path)).status).toBe(404);
  expect((await signedIn(guest, path, comment)).status).toBe(404);
});

it.each(["leave", "remove"] as const)(
  "keeps the exact latest shared entry when the author departs by %s",
  async (departure) => {
    service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
    const d1 = await service.d1();
    const [owner, author, guest] = await Promise.all([
      createTestAccount(d1),
      createTestAccount(d1, { name: "Ana" }),
      createTestAccount(d1),
    ]);
    await seedWorkspaces(d1, owner, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
    await addWorkspaceMember(d1, workspaceId, author);
    await addWorkspaceMember(d1, workspaceId, guest, { role: "guest" });
    const id = await publish(author, "Older design");
    const shared = await signedIn(author, `/${id}/share`, { workspaceId });
    const { entryId } = z.object({ entryId: z.uuid() }).parse(await shared.json());
    const path = `/shared/${workspaceId}/${entryId}`;
    const threadId = randomUUID();
    expect(
      (
        await signedIn(guest, `${path}/comments`, {
          kind: "create",
          id: threadId,
          version: 1,
          anchor: {
            kind: "text",
            path: "h1:nth-of-type(1)",
            start: 0,
            end: 5,
            quote: "Older",
            prefix: "",
            suffix: " design",
            uniqueAtCapture: true,
          },
          text: "Keep this discussion",
        })
      ).status,
    ).toBe(204);
    await publish(author, "Retained retry design", id);
    expect((await signedIn(guest, `${path}?known=2`)).status).toBe(204);

    const route = departure === "leave" ? "leave" : `members/${author.accountId}`;
    const actor = departure === "leave" ? author : owner;
    expect(
      (
        await service.fetch(`/v1/workspaces/${workspaceId}/${route}`, {
          method: departure === "leave" ? "POST" : "DELETE",
          headers: { Authorization: `Bearer ${actor.sessionToken}` },
        })
      ).status,
    ).toBe(200);
    expect((await signedIn(author, path)).status).toBe(404);

    const copy = await signedIn(guest, `${path}?known=2`);
    expect(copy.status).toBe(200);
    expect(await copy.json()).toEqual({
      workspaceId,
      entryId,
      projectId: null,
      authorName: "Ana",
      formerMember: true,
      title: "Retained retry design",
      html: "<h1>Retained retry design</h1>",
      version: 2,
      latestVersion: 2,
      updatedAt: expect.any(Number),
    });
    const mention = `/mentions/${workspaceId}`;
    const retainedMetadata = {
      items: [
        {
          entryId,
          title: "Retained retry design",
          authorName: "Ana",
          formerMember: true,
          version: 2,
        },
      ],
    };
    expect(await (await signedIn(guest, `${mention}/${id}`)).json()).toMatchObject(
      retainedMetadata,
    );
    expect(await (await signedIn(guest, `${mention}/${entryId}`)).json()).toMatchObject(
      retainedMetadata,
    );
    expect((await signedIn(author, `${mention}/${id}`)).status).toBe(404);
    expect((await signedIn(guest, `${path}?version=1`)).status).toBe(404);
    expect(
      (
        await signedIn(guest, `${path}/comments`, {
          kind: "reply",
          id: randomUUID(),
          threadId,
          text: "Still here",
        })
      ).status,
    ).toBe(204);
    expect(await (await signedIn(guest, `${path}/comments`)).json()).toMatchObject({
      items: [
        { id: threadId, messages: [{ text: "Keep this discussion" }, { text: "Still here" }] },
      ],
    });
    expect((await signedIn(guest, path, {})).status).toBe(403);
    expect(await (await signedIn(guest, "/search?q=Retained")).json()).toMatchObject({
      hits: [{ id: entryId, title: "Retained retry design", version: 2 }],
    });

    await publish(author, "Original only", id);
    await addWorkspaceMember(d1, workspaceId, author);
    const next = await signedIn(author, `/${id}/share`, { workspaceId });
    const { entryId: nextEntryId } = z.object({ entryId: z.uuid() }).parse(await next.json());
    expect(nextEntryId).not.toBe(entryId);
    expect(await (await signedIn(guest, `${mention}/${id}`)).json()).toMatchObject(
      retainedMetadata,
    );
    expect(await (await signedIn(guest, `${mention}/${entryId}`)).json()).toMatchObject(
      retainedMetadata,
    );
    expect(await (await signedIn(guest, `${mention}/${nextEntryId}`)).json()).toMatchObject({
      items: [{ entryId: nextEntryId, title: "Original only", version: 3 }],
    });
    expect(await (await signedIn(guest, path)).json()).toMatchObject({
      title: "Retained retry design",
      formerMember: true,
    });
    expect((await signedIn(owner, path, {})).status).toBe(204);
    expect((await signedIn(guest, path)).status).toBe(404);
    expect(await (await signedIn(author, `/${id}/versions/3`)).json()).toMatchObject({
      title: "Original only",
    });
  },
);

it("retries a failed Workspace copy through the scheduled sweep after the author rejoins", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const d1 = await service.d1();
  const [owner, author] = await Promise.all([
    createTestAccount(d1),
    createTestAccount(d1, { name: "Ana at departure" }),
  ]);
  await seedWorkspaces(d1, owner, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(d1, workspaceId, author);
  const id = await publish(author, "Retry before copying");
  const share = await signedIn(author, `/${id}/share`, { workspaceId });
  const { entryId } = z.object({ entryId: z.uuid() }).parse(await share.json());
  const path = `/shared/${workspaceId}/${entryId}`;
  const content = await service.miniflare.getR2Bucket("EXPLAINER_CONTENT", "sigo-server");
  const originalPrefix = `${author.accountId}/${id}/`;
  const copyPrefix = `workspace-copies/${workspaceId}/${entryId}/`;
  const [object] = (await content.list({ prefix: originalPrefix })).objects;
  if (!object) throw new Error("Expected the published Explainer object");
  const original = await (await content.get(object.key))?.text();
  if (!original) throw new Error("Expected the published Explainer HTML");
  await content.delete(object.key);
  const left = await service.fetch(`/v1/workspaces/${workspaceId}/leave`, {
    method: "POST",
    headers: { Authorization: `Bearer ${author.sessionToken}` },
  });
  expect(left.status).toBe(200);
  const pending = await signedIn(owner, path);
  expect(pending.status).toBe(503);
  expect(await pending.json()).toEqual({ code: "COPY_PENDING" });
  await d1
    .prepare("UPDATE accounts SET name = ? WHERE id = ?")
    .bind("Ana after rejoin", author.accountId)
    .run();
  await addWorkspaceMember(d1, workspaceId, author);
  expect((await signedIn(owner, path)).status).toBe(503);
  expect((await content.list({ prefix: copyPrefix })).objects).toHaveLength(0);
  await content.put(object.key, original);
  const worker = await service.miniflare.getWorker();
  const sweep = await worker.scheduled({ cron: "*/5 * * * *" });
  expect(sweep.outcome).toBe("ok");
  expect((await content.list({ prefix: copyPrefix })).objects).toHaveLength(1);
  expect(await (await signedIn(owner, path)).json()).toMatchObject({
    authorName: "Ana at departure",
    formerMember: true,
    title: "Retry before copying",
  });
  await worker.scheduled({ cron: "*/5 * * * *" });
  expect((await content.list({ prefix: copyPrefix })).objects).toHaveLength(1);
});
