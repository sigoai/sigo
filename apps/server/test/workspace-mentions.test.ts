import { randomBytes, randomUUID } from "node:crypto";

import { documentThreadSchema } from "@sigo/comments/contract";
import {
  accountPushDevicePath,
  pushCredentialIssuedSchema,
  pushCredentialPath,
  pushInstallationPath,
  pushCredentialSendSchema,
} from "@sigo/notifications/contract";
import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  workspaceInboxOutputSchema,
  workspaceSyncRpcBasePath,
} from "@sigo/workspaces/contract";
import { expect, onTestFinished, test } from "vitest";
import { z } from "zod";

import { createTestAccount, createTestSession, type TestAccount } from "./accounts.ts";
import { grantRpc } from "./grant-fixtures.ts";
import { startService } from "./service.ts";
import { openNotification, visiblePush } from "./workspace-push-helpers.ts";
import { createWorkspaceViaApi, joinMemberViaInviteLink } from "./workspace-tasks-helpers.ts";

// Who waits for a person, as their account Inbox says it on every device (ADR-0112), through the built API
// Worker with its real store, alarm and D1.

const SECRET = "the launch code is 4711";

async function setup(outbound?: (request: Request) => Promise<Response>) {
  const service = await startService({ email: "recording", ...(outbound && { outbound }) });
  onTestFinished(() => service.dispose());
  const d1 = await service.d1();
  const people = {
    ada: await createTestAccount(d1, { name: "Ada", email: "ada@example.com" }),
    bea: await createTestAccount(d1, { name: "Bea", email: "bea@example.com" }),
    cem: await createTestAccount(d1, { name: "Cem", email: "cem@example.com" }),
  };
  const { ada, bea, cem } = people;
  const open = async (key: string, name: string) => {
    const workspace = await createWorkspaceViaApi(service, bea.sessionToken, { key, name });
    for (const { sessionToken } of [ada, cem])
      await joinMemberViaInviteLink(service, bea.sessionToken, sessionToken, workspace.id);
    return workspace;
  };
  const request = (account: TestAccount, method: string, path: string, body?: object) =>
    service.fetch(path, {
      method,
      headers: {
        Origin: "https://web.test",
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
        "x-sigo-recovery-generation": "1",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  const send = async (account: TestAccount, workspaceId: string, type: string, payload: object) => {
    const mutationId = crypto.randomUUID();
    const response = await request(
      account,
      "POST",
      `${workspaceSyncRpcBasePath(workspaceId)}/mutate`,
      { json: { recoveryGeneration: 1, mutationId, type, payload } },
    );
    expect(response.status).toBe(200);
  };
  const inbox = async (token: string) => {
    const response = await service.fetch("/v1/workspaces/inbox", {
      headers: { Origin: "https://web.test", Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    return workspaceInboxOutputSchema.strict().parse(await response.json());
  };
  /** All that D1 keeps about who waits. */
  const stored = async () =>
    JSON.stringify(
      (await d1.prepare("SELECT * FROM workspace_mention_summaries ORDER BY account_id").all())
        .results,
    );
  const mention = (account: TestAccount, workspaceId: string, id: string, more: object = {}) =>
    send(bea, workspaceId, "comments.post", {
      id,
      subject: { kind: "task", id: "task" },
      body: `[@You](sigo://member/${account.accountId}) ${SECRET}`,
      ...more,
    });
  const payments = await open("PAY", "Payments");
  await send(bea, payments.id, "tasks.create", { id: "task", title: "Pay suppliers" });
  return { ...people, service, d1, open, request, send, inbox, stored, mention, payments };
}

test("tells a person on every device who waits in each Workspace, and nobody else", async () => {
  const s = await setup();
  const { ada, bea, cem, payments } = s;
  await s.mention(ada, payments.id, "first");
  await expect.poll(() => s.inbox(ada.sessionToken)).toHaveProperty("waitingMentions");
  const crit = await s.open("CRIT", "Design Crit");
  await s.send(bea, crit.id, "tasks.create", { id: "task", title: "Pick a color" });
  await s.mention(ada, crit.id, "second", { via: "Codex" });

  await s.send(bea, payments.id, "tasks.create", { id: "other", title: "Check invoice" });
  await s.mention(ada, payments.id, "third", { subject: { kind: "task", id: "other" } });

  const phone = await createTestSession(s.d1, ada.accountId);
  await expect.poll(async () => (await s.inbox(phone)).waitingMentions?.length).toBe(2);
  await expect.poll(async () => (await s.inbox(phone)).waiting?.[0]?.total).toBe(2);
  const said = await s.inbox(phone);
  expect(said.waiting).toMatchObject([
    {
      workspace: { id: payments.id },
      total: 2,
      items: [
        { reason: "mention", commentId: "first", actorName: "Bea", subject: { key: "PAY-1" } },
        {
          reason: "mention",
          commentId: "third",
          subject: { key: "PAY-2", title: "Check invoice" },
        },
      ],
    },
    { workspace: { id: crit.id }, total: 1, items: [{ commentId: "second" }] },
  ]);
  expect(said).not.toHaveProperty("mentions");
  const { items, waitingMentions } = said;
  // An installed app that does not know them still reads the rest.
  const installed = workspaceInboxOutputSchema.omit({ waitingMentions: true, waiting: true });
  expect(installed.parse(said)).toEqual({ items: [], notifications: [] });
  expect(items).toEqual([]);
  expect(waitingMentions).toMatchObject([
    {
      workspace: { id: payments.id, name: "Payments", color: "tile-1" },
      subject: { kind: "task", id: "task", key: "PAY-1", title: "Pay suppliers" },
      commentId: "first",
      actorName: "Bea",
      via: null,
      excerpt: `@You ${SECRET}`,
    },
    { workspace: { name: "Design Crit" }, subject: { key: "CRIT-1" }, via: "Codex" },
  ]);
  const empty = { items: [], notifications: [], waiting: [] };
  for (const other of [bea, cem]) expect(await s.inbox(other.sessionToken)).toEqual(empty);

  // Pausing hides both Inbox projections only for the affected Workspace.
  await grantRpc(s.d1, payments.id, "setMemberPaused", { subject: ada.accountId, applied: true });
  expect(await s.inbox(phone)).toEqual({
    ...said,
    waiting: [said.waiting?.[1]],
    waitingMentions: [waitingMentions?.[1]],
  });
  await grantRpc(s.d1, payments.id, "setMemberPaused", { subject: ada.accountId, applied: false });

  // Reading on one device settles it on all.
  await s.send(ada, payments.id, "comments.markUpdatesRead", {
    subjects: [{ kind: "task", id: "task" }],
    through: 1_000,
  });
  await expect
    .poll(async () =>
      (await s.inbox(phone)).waitingMentions?.map(({ subject }) =>
        subject.kind === "task" ? subject.key : null,
      ),
    )
    .toEqual(["CRIT-1", "PAY-2"]);
  await s.send(ada, payments.id, "comments.post", { id: "answer", threadId: "third", body: "Yes" });
  await s.send(ada, crit.id, "comments.post", { id: "reply", threadId: "second", body: "Red" });
  await expect.poll(async () => (await s.inbox(phone)).waitingMentions).toBeUndefined();
  expect(await s.stored()).not.toContain(SECRET);
});

test("only the assignee sees the assignment, and v5 and v6 see only mentions as waiting", async () => {
  const s = await setup();
  const { ada, bea, cem, payments } = s;
  const subject = { kind: "task", id: "task" };
  const assign = (recipient: TestAccount | null) =>
    s.send(bea, payments.id, "tasks.update", {
      id: "task",
      assignee: recipient && { kind: "member", accountId: recipient.accountId },
    });
  const inbox = () => s.inbox(ada.sessionToken);
  const pull = async (version = "5") => {
    const response = await s.service.fetch(`${workspaceSyncRpcBasePath(payments.id)}/pull`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ada.sessionToken}`,
        "Content-Type": "application/json",
        [WORKSPACE_SYNC_CONTRACT_HEADER]: version,
        ...(version === "6" && { "x-sigo-recovery-generation": "1" }),
      },
      body: JSON.stringify({
        json: { sinceSeq: 0, ...(version === "6" && { recoveryGeneration: 1 }) },
      }),
    });
    expect(response.status).toBe(200);
    const { json } = (await response.json()) as {
      json: { collections: { collection: string; items: unknown[] }[] };
    };
    return json.collections.find(({ collection }) => collection === "comment_updates")?.items;
  };
  await assign(ada);
  await expect
    .poll(async () => (await inbox()).waiting)
    .toMatchObject([
      {
        total: 1,
        items: [
          { reason: "assignment", commentId: null, actorName: "Bea", subject: { key: "PAY-1" } },
        ],
      },
    ]);
  expect((await inbox()).waitingMentions).toBeUndefined();
  for (const other of [bea, cem]) expect((await s.inbox(other.sessionToken)).waiting).toEqual([]);
  const old = await pull();
  expect(old).toMatchObject([{ mentionedAt: null, news: { kind: "owner" } }]);
  expect(old?.[0]).not.toHaveProperty("waiting");
  expect(await pull("6")).toEqual(old);
  await s.send(bea, payments.id, "tasks.create", { id: "other", title: "Check invoice" });
  await s.mention(ada, payments.id, "first", { subject: { kind: "task", id: "other" } });
  await expect
    .poll(async () => (await inbox()).waitingMentions)
    .toMatchObject([{ commentId: "first" }]);
  expect(await pull()).toEqual(
    expect.arrayContaining([expect.objectContaining({ mentionedAt: expect.any(Number) })]),
  );
  await assign(cem);
  await expect.poll(async () => (await inbox()).waiting?.[0]?.total).toBe(1);
  await assign(ada);
  await expect.poll(async () => (await inbox()).waiting?.[0]?.total).toBe(2);
  await s.send(ada, payments.id, "comments.markUpdatesRead", {
    subjects: [subject],
    through: 1_000,
  });
  await expect.poll(async () => (await inbox()).waiting?.[0]?.total).toBe(1);
  await assign(null);
  await assign(ada);
  await expect.poll(async () => (await inbox()).waiting?.[0]?.total).toBe(2);
  await s.send(bea, payments.id, "tasks.delete", { id: "task" });
  await expect.poll(async () => (await inbox()).waiting?.[0]?.total).toBe(1);
});

test("republishes an unreadable Inbox summary without opening its Workspace", async () => {
  const { ada, payments, inbox, mention, d1 } = await setup();
  await mention(ada, payments.id, "first");
  const waiting = async () => (await inbox(ada.sessionToken)).waitingMentions?.[0]?.commentId;
  await expect.poll(waiting).toBe("first");
  await d1
    .prepare("UPDATE workspace_mention_summaries SET mention = '{}' WHERE account_id = ?")
    .bind(ada.accountId)
    .run();
  expect((await inbox(ada.sessionToken)).waiting).toBeUndefined();
  await expect.poll(waiting).toBe("first");
});

test("posts a comment while D1 cannot be written, and tells of it once it can", async () => {
  const s = await setup();
  const { ada, payments } = s;
  await s.d1.prepare("ALTER TABLE workspace_mention_summaries RENAME TO away").run();
  await s.mention(ada, payments.id, "first");
  await s.send(ada, payments.id, "tasks.update", { id: "task", title: "Pay all suppliers" });
  await new Promise((resolve) => setTimeout(resolve, 500));
  await s.d1.prepare("ALTER TABLE away RENAME TO workspace_mention_summaries").run();
  expect(await s.stored()).toBe("[]");
  // The alarm of the store comes back by itself. Nobody writes anything in between.
  await expect
    .poll(async () => (await s.inbox(ada.sessionToken)).waitingMentions?.[0]?.subject.title, {
      timeout: 45_000,
      interval: 500,
    })
    .toBe("Pay all suppliers");
}, 60_000);

test("forgets the text of what is taken back, in D1 too", async () => {
  const s = await setup();
  const { ada, bea, cem, payments } = s;
  const waits = () => expect.poll(() => s.stored()).toContain(SECRET);
  const gone = async () => {
    await expect.poll(() => s.stored()).not.toContain(SECRET);
    expect((await s.inbox(ada.sessionToken)).waitingMentions).toBeUndefined();
  };
  await s.mention(ada, payments.id, "edited");
  await waits();
  await s.send(bea, payments.id, "comments.edit", { id: "edited", body: "Never mind" });
  await gone();
  await s.mention(ada, payments.id, "deleted");
  await waits();
  await s.send(bea, payments.id, "comments.delete", { id: "deleted" });
  await gone();
  await s.mention(ada, payments.id, "with-task");
  await waits();
  await s.send(bea, payments.id, "tasks.delete", { id: "task" });
  await gone();
  await s.send(bea, payments.id, "tasks.restore", { id: "task" });
  await waits();

  // In the same write as the departure, whatever the store does afterwards.
  const left = await s.request(ada, "POST", `/v1/workspaces/${payments.id}/leave`, {});
  expect(left.status).toBe(200);
  expect(await s.stored()).not.toContain(ada.accountId);
  await s.mention(cem, payments.id, "for-cem");
  await waits();
  const path = `/v1/workspaces/${payments.id}`;
  const removed = await s.request(bea, "DELETE", `${path}/members/${cem.accountId}`, {});
  expect(removed.status).toBe(200);
  expect(await s.stored()).not.toContain(SECRET);
});

test("a deleted Workspace waits for nobody, until it is restored", async () => {
  const s = await setup();
  const { ada, bea, payments } = s;
  await s.mention(ada, payments.id, "first");
  await expect.poll(() => s.stored()).toContain(SECRET);
  const path = `/v1/workspaces/${payments.id}`;
  const { version } = payments;
  expect((await s.request(bea, "DELETE", path, { version })).status).toBe(200);
  expect(await s.stored()).toBe("[]");
  expect((await s.inbox(ada.sessionToken)).waitingMentions).toBeUndefined();
  expect((await s.request(bea, "POST", `${path}/restore`)).status).toBe(200);
  await expect
    .poll(async () => (await s.inbox(ada.sessionToken)).waitingMentions)
    .toMatchObject([{ commentId: "first" }]);

  const deleted = await s.request(ada, "POST", "/api/auth/delete-user", {});
  expect(deleted.status).toBe(200);
  await expect.poll(() => s.stored()).not.toContain(ada.accountId);
});

test("the account Inbox publishes a Document link through D1 and clears it on reply", async () => {
  const s = await setup();
  const { ada, bea, payments } = s;
  const subject = { kind: "document", id: "01989fac-12ab-7abc-8def-1234567890ab" };
  await s.send(bea, payments.id, "documents.create", { id: subject.id, title: "Runbook" });
  await s.mention(ada, payments.id, "first", {
    subject,
    anchor: {
      start: "AAEA",
      end: "AAEB",
      blockId: "p",
      generation: 1,
      quote: "Hello",
      state: "anchored",
    },
  });
  await expect
    .poll(async () => (await s.inbox(ada.sessionToken)).waitingMentions)
    .toMatchObject([
      {
        workspace: { name: "Payments" },
        subject: { ...subject, title: "Runbook" },
        actorName: "Bea",
        commentId: "first",
      },
    ]);
  await s.send(ada, payments.id, "comments.post", { id: "reply", threadId: "first", body: "Done" });
  await expect.poll(async () => (await s.inbox(ada.sessionToken)).waitingMentions).toBeUndefined();
});

test("delivers a sealed Document mention and clears it when the phone reads the thread", async () => {
  const messages: unknown[] = [];
  const s = await setup(async (request) => {
    messages.push(await request.json());
    return Response.json({ data: { status: "ok", id: randomUUID() } });
  });
  const device = randomUUID();
  const key = randomBytes(32);
  const registered = await s.request(s.ada, "PUT", accountPushDevicePath(device), {
    token: "ExpoPushToken[" + device + "]",
    platform: "ios",
    encryptionKey: key.toString("base64"),
  });
  expect(registered.status).toBe(200);
  const subject = { kind: "document", id: "01989fac-12ab-7abc-8def-1234567890ab" };
  await s.send(s.bea, s.payments.id, "documents.create", { id: subject.id, title: "Runbook" });
  await s.mention(s.ada, s.payments.id, "first", {
    subject,
    anchor: {
      start: "AAEA",
      end: "AAEB",
      blockId: "p",
      generation: 1,
      quote: "Hello",
      state: "anchored",
    },
  });
  await expect.poll(() => messages.length, { timeout: 15_000 }).toBe(1);
  expect(visiblePush(messages[0])).not.toMatch(/Bea|Runbook|launch code/);
  expect(openNotification(messages[0], key)).toMatchObject({
    title: "Bea in Runbook",
    message: "@You " + SECRET,
    workspace: {
      workspaceId: s.payments.id,
      taskId: null,
      documentId: subject.id,
      commentId: "first",
      reason: "mention",
    },
  });
  const response = await s.request(
    s.ada,
    "POST",
    workspaceSyncRpcBasePath(s.payments.id) + "/query",
    {
      json: {
        recoveryGeneration: 1,
        type: "comments.getDocumentThread",
        payload: { documentId: subject.id, commentId: "first" },
      },
    },
  );
  expect(response.status).toBe(200);
  const {
    json: { result: page },
  } = z.object({ json: z.object({ result: documentThreadSchema }) }).parse(await response.json());
  expect(page.anchor?.quote).toBe("Hello");
  expect(page.unread?.through).toBeGreaterThan(0);
  await s.send(s.ada, s.payments.id, "comments.markUpdatesRead", {
    subjects: [subject],
    commentIds: ["first"],
    through: page.unread?.through,
    deviceId: device,
  });
  await expect
    .poll(async () => (await s.inbox(s.ada.sessionToken)).waitingMentions)
    .toBeUndefined();
  expect(messages).toHaveLength(1);
  await s.send(s.ada, s.payments.id, "comments.post", {
    id: "answer",
    threadId: "first",
    body: "Confirmed",
  });
  const readBack = await s.request(
    s.bea,
    "POST",
    workspaceSyncRpcBasePath(s.payments.id) + "/query",
    {
      json: {
        recoveryGeneration: 1,
        type: "comments.getDocumentThread",
        payload: { documentId: subject.id, commentId: "first" },
      },
    },
  );
  expect(await readBack.json()).toMatchObject({
    json: {
      result: {
        commentThreads: [
          {
            id: "first",
            comments: [{ id: "first" }, { id: "answer", body: "Confirmed" }],
          },
        ],
      },
    },
  });
}, 30_000);

async function encryptedMention(platform: "ios" | "android") {
  const messages: unknown[] = [];
  const s = await setup(async (request) => {
    messages.push(await request.json());
    return Response.json({ data: { status: "ok", id: randomUUID() } });
  });
  const device = randomUUID();
  const key = randomBytes(32);
  for (const [id, encryptionKey] of [
    [device, key.toString("base64")],
    [randomUUID(), undefined],
  ] as const) {
    const response = await s.service.fetch(accountPushDevicePath(id), {
      method: "PUT",
      headers: {
        Origin: "https://web.test",
        Authorization: `Bearer ${s.ada.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: "ExpoPushToken[" + id + "]", platform, encryptionKey }),
    });
    expect(response.status).toBe(encryptionKey ? 200 : 400);
  }
  await s.mention(s.ada, s.payments.id, "first");
  await expect.poll(() => messages.length, { timeout: 15_000 }).toBe(1);
  const message = messages[0];
  expect(visiblePush(message)).not.toMatch(/Bea|Pay suppliers|launch code|PAY-1/);
  expect(openNotification(message, key)).toMatchObject({
    title: "Bea in PAY-1",
    message: "@You " + SECRET,
    workspace: {
      workspaceId: s.payments.id,
      taskId: "task",
      commentId: "first",
      reason: "mention",
    },
  });
  return { s, device, key, messages, message };
}

test("seals a Task mention for a keyed iPhone and rejects keyless registrations", async () => {
  const { message, device } = await encryptedMention("ios");
  expect(message).toMatchObject({
    title: "Sigo",
    mutableContent: true,
    interruptionLevel: "active",
    to: "ExpoPushToken[" + device + "]",
    data: { registration: device },
  });
}, 30_000);

test("sends a data-only Android Task mention and withdraws it on the same tag", async () => {
  const { s, device, key, messages, message } = await encryptedMention("android");
  expect(message).toEqual({
    priority: "high",
    to: "ExpoPushToken[" + device + "]",
    data: { registration: device, sealed: expect.any(String) },
    ttl: 86400,
  });
  await s.send(s.ada, s.payments.id, "comments.markUpdatesRead", {
    subjects: [{ kind: "task", id: "task" }],
    through: 100,
  });
  await expect.poll(() => messages.length).toBe(2);
  const collapse = openNotification(message, key).collapse;
  expect(collapse).toBeTruthy();
  expect(openNotification(messages[1], key)).toMatchObject({
    state: "handled",
    collapse,
  });
  expect(messages[1]).not.toHaveProperty("sound");
}, 30_000);

test("a self-hosted Service sends and withdraws a sealed Task alert through the official gateway", async () => {
  const delivered: unknown[] = [];
  const tickets: string[] = [];
  const receipts: string[] = [];
  const gateway = await startService({
    origin: "https://api.sigo.sh",
    outbound: async (request) => {
      if (request.url.endsWith("/getReceipts")) {
        const { ids } = (await request.json()) as { ids: string[] };
        receipts.push(...ids);
        return Response.json({ data: Object.fromEntries(ids.map((id) => [id, { status: "ok" }])) });
      }
      delivered.push(await request.json());
      const id = randomUUID();
      tickets.push(id);
      return Response.json({ data: { status: "ok", id } });
    },
  });
  onTestFinished(() => gateway.dispose());
  const device = randomUUID();
  const key = randomBytes(32);
  const token = "ExpoPushToken[iphone]";
  const installation = pushInstallationPath(randomUUID());
  const headers = {
    Authorization: "Bearer " + randomBytes(32).toString("base64url"),
    "Content-Type": "application/json",
  };
  const issued = await gateway.fetch(installation + "/credentials", {
    method: "POST",
    headers,
    body: JSON.stringify({ registration: device, token, platform: "ios" }),
  });
  const { credential } = pushCredentialIssuedSchema.parse(await issued.json());
  const plaintext = await gateway.fetch(pushCredentialPath("send"), {
    method: "POST",
    headers: { Authorization: "Bearer " + credential, "Content-Type": "application/json" },
    body: JSON.stringify({
      id: randomUUID(),
      message: {
        ttl: 60,
        priority: "high",
        data: { registration: device, sealed: randomBytes(64).toString("base64"), text: SECRET },
      },
    }),
  });
  expect(plaintext.status).toBe(400);
  expect(delivered).toHaveLength(0);
  const routes: string[] = [];
  const forwards: string[] = [];
  const s = await setup(async (request) => {
    const url = new URL(request.url);
    routes.push(url.origin + url.pathname);
    if (url.origin !== gateway.origin.origin) return new Response(null, { status: 599 });
    const body = await request.text();
    if (url.pathname === pushCredentialPath("send")) {
      forwards.push(body);
      if (routes.length === 1) return Response.json(null);
    }
    return gateway.fetch(url.pathname, {
      method: "POST",
      headers: Object.fromEntries(request.headers),
      body,
    });
  });
  const register = (origin: string) =>
    s.request(s.ada, "PUT", accountPushDevicePath(device), {
      token,
      platform: "ios",
      encryptionKey: key.toString("base64"),
      gatewayCredential: { gateway: origin, credential },
    });
  expect((await register("https://untrusted.example")).status).toBe(400);
  expect((await register(gateway.origin.origin)).status).toBe(200);
  await s.mention(s.ada, s.payments.id, "first");
  await expect.poll(() => delivered.length, { timeout: 55_000 }).toBe(1);
  expect(delivered[0]).toMatchObject({ to: token, interruptionLevel: "active", sound: "default" });
  expect(visiblePush(delivered[0])).not.toMatch(/Bea|Pay suppliers|launch code|PAY-1|service.test/);
  const alert = openNotification(delivered[0], key);
  expect(alert).toMatchObject({
    title: "Bea in PAY-1",
    message: "@You " + SECRET,
    workspace: {
      service: s.service.origin.origin,
      workspaceId: s.payments.id,
      taskId: "task",
      commentId: "first",
      reason: "mention",
    },
  });
  await s.send(s.ada, s.payments.id, "comments.markUpdatesRead", {
    subjects: [{ kind: "task", id: "task" }],
    through: 100,
  });
  await expect.poll(() => delivered.length).toBe(2);
  expect(delivered[1]).toMatchObject({ collapseId: alert.collapse, interruptionLevel: "passive" });
  expect(delivered[1]).not.toHaveProperty("sound");
  expect(openNotification(delivered[1], key)).toMatchObject({ state: "handled", message: null });
  expect(routes).toEqual(Array(3).fill(gateway.origin.origin + pushCredentialPath("send")));
  for (const body of forwards) {
    expect(visiblePush(JSON.parse(body))).not.toMatch(
      /Bea|Pay suppliers|launch code|PAY-1|ExpoPushToken|service.test/,
    );
    expect(pushCredentialSendSchema.parse(JSON.parse(body)).message.data.registration).toBe(device);
  }
  const worker = await s.service.miniflare.getWorker();
  await worker.scheduled({
    cron: "*/5 * * * *",
    scheduledTime: new Date(Date.now() + 16 * 60_000),
  });
  expect(receipts.sort()).toEqual(tickets.sort());
  expect(routes[3]).toBe(gateway.origin.origin + pushCredentialPath("receipts"));
  expect((await gateway.fetch(installation, { method: "DELETE", headers })).status).toBe(200);
  await s.mention(s.ada, s.payments.id, "next");
  await expect.poll(() => routes.length, { timeout: 15_000 }).toBe(5);
  expect(delivered).toHaveLength(2);
}, 120_000);

test("a failed receipt lookup leaves other phones eligible for expiry and retries only the failed route", async () => {
  const tickets = [randomUUID(), randomUUID(), randomUUID()];
  const checked: string[] = [];
  const sent: string[] = [];
  const s = await setup(async (request) => {
    if (request.url.endsWith("/receipts")) {
      const { ids } = z.object({ ids: z.array(z.string()) }).parse(await request.json());
      checked.push(...ids);
      if (checked.length === 1) return new Response(null, { status: 503 });
      return Response.json({
        data: Object.fromEntries(
          ids.map((id) => [id, { status: "error", details: { error: "DeviceNotRegistered" } }]),
        ),
      });
    }
    const { message } = pushCredentialSendSchema.parse(await request.json());
    sent.push(message.data.registration);
    return Response.json({ data: { status: "ok", id: tickets[sent.length - 1] } });
  });
  for (const device of [randomUUID(), randomUUID()]) {
    const response = await s.request(s.ada, "PUT", accountPushDevicePath(device), {
      token: "ExpoPushToken[" + device + "]",
      platform: "ios",
      encryptionKey: randomBytes(32).toString("base64"),
      gatewayCredential: {
        gateway: "https://api.sigo.sh",
        credential: randomBytes(32).toString("base64url"),
      },
    });
    expect(response.status).toBe(200);
  }
  await s.mention(s.ada, s.payments.id, "first");
  await expect.poll(() => sent.length).toBe(2);
  const worker = await s.service.miniflare.getWorker();
  const sweep = () =>
    worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date(Date.now() + 16 * 60_000) });
  await sweep();
  expect(checked).toHaveLength(2);
  expect(checked).toEqual(expect.arrayContaining(tickets.slice(0, 2)));
  await sweep();
  expect(checked).toEqual([checked[0], checked[1], checked[0]]);
  const current = randomUUID();
  const registration = await s.request(s.ada, "PUT", accountPushDevicePath(current), {
    token: "ExpoPushToken[" + current + "]",
    platform: "ios",
    encryptionKey: randomBytes(32).toString("base64"),
    gatewayCredential: {
      gateway: "https://api.sigo.sh",
      credential: randomBytes(32).toString("base64url"),
    },
  });
  expect(registration.status).toBe(200);
  await s.mention(s.ada, s.payments.id, "next");
  await expect.poll(() => sent.slice(2)).toEqual([current]);
}, 40_000);

test("retries only the failed phone, replaces each Task alert and skips the phone that read it", async () => {
  const first = randomUUID();
  const second = randomUUID();
  const key = randomBytes(32);
  const messages: { to: string; collapseId: string; sound?: string; interruptionLevel: string }[] =
    [];
  const receipts: string[][] = [];
  const expired = new Set<string>();
  const s = await setup(async (request) => {
    if (request.url.endsWith("/getReceipts")) {
      const { ids } = (await request.json()) as { ids: string[] };
      receipts.push(ids);
      return Response.json({
        data: Object.fromEntries(
          ids.map((id) => [
            id,
            expired.has(id)
              ? { status: "error", details: { error: "DeviceNotRegistered" } }
              : { status: "ok" },
          ]),
        ),
      });
    }
    const message = (await request.json()) as (typeof messages)[number];
    messages.push(message);
    if (message.to.includes(second) && messages.length <= 2)
      return new Response(null, { status: 503 });
    const id = randomUUID();
    if (message.to.includes(second)) expired.add(id);
    return Response.json({ data: { status: "ok", id } });
  });
  for (const id of [first, second]) {
    const registration = await s.request(s.ada, "PUT", accountPushDevicePath(id), {
      token: "ExpoPushToken[" + id + "]",
      platform: "ios",
      encryptionKey: key.toString("base64"),
    });
    expect(registration.status).toBe(200);
  }
  const post = (id: string) => s.mention(s.ada, s.payments.id, id);
  const read = (deviceId?: string) =>
    s.send(s.ada, s.payments.id, "comments.markUpdatesRead", {
      subjects: [{ kind: "task", id: "task" }],
      through: 100,
      deviceId,
    });
  await post("first");
  await expect.poll(() => messages.length, { timeout: 48_000 }).toBe(3);
  expect(
    messages
      .slice(0, 2)
      .map((m) => m.to)
      .sort(),
  ).toEqual([first, second].map((id) => "ExpoPushToken[" + id + "]").sort());
  expect(messages[2]?.to).toContain(second);
  await post("newer");
  await expect.poll(() => messages.length, { timeout: 15_000 }).toBe(5);
  expect(
    messages.slice(3).map((message) => openNotification(message, key).workspace?.commentId),
  ).toEqual(["newer", "newer"]);
  await read(first);
  await expect.poll(() => messages.length).toBe(6);
  expect(messages[5]).toMatchObject({
    to: "ExpoPushToken[" + second + "]",
    interruptionLevel: "passive",
  });
  expect(messages[5]?.sound).toBeUndefined();
  expect(openNotification(messages[5], key)).toMatchObject({ state: "handled", message: null });
  expect(new Set(messages.map((m) => m.collapseId)).size).toBe(1);
  expect(messages.slice(0, 5).every((m) => m.sound === "default")).toBe(true);

  const worker = await s.service.miniflare.getWorker();
  const sweep = (time: number) =>
    worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date(time) });
  await sweep(Date.now());
  expect(receipts).toEqual([]);
  await sweep(Date.now() + 16 * 60_000);
  await sweep(Date.now() + 17 * 60_000);
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toHaveLength(5);
  await post("after");
  await expect.poll(() => messages.length, { timeout: 15_000 }).toBe(7);
  expect(messages[6]?.to).toContain(first);
  await read();
  await expect.poll(() => messages.length).toBe(8);
  expect(openNotification(messages[7], key).state).toBe("handled");
}, 100_000);

test("seals one assignment per phone and withdraws it on reassignment", async () => {
  const messages: unknown[] = [];
  const s = await setup(async (request) => {
    messages.push(await request.json());
    return Response.json({ data: { status: "ok", id: randomUUID() } });
  });
  const key = randomBytes(32);
  for (const platform of ["ios", "android"]) {
    const registration = await s.request(s.ada, "PUT", accountPushDevicePath(randomUUID()), {
      token: "ExpoPushToken[" + platform + "]",
      platform,
      encryptionKey: key.toString("base64"),
    });
    expect(registration.status).toBe(200);
  }
  const assign = (recipient: TestAccount) =>
    s.send(s.bea, s.payments.id, "tasks.update", {
      id: "task",
      assignee: { kind: "member", accountId: recipient.accountId },
    });
  await assign(s.ada);
  await expect.poll(() => messages.length, { timeout: 15_000 }).toBe(2);
  expect(visiblePush(messages)).not.toMatch(/Bea|Pay suppliers|PAY-1/);
  const alerts = messages.map((message) => openNotification(message, key));
  for (const alert of alerts)
    expect(alert).toMatchObject({
      title: "Bea gave you PAY-1",
      message: "Pay suppliers",
      workspace: {
        workspaceId: s.payments.id,
        taskId: "task",
        commentId: null,
        reason: "assignment",
      },
    });
  await assign(s.cem);
  await expect.poll(() => messages.length).toBe(4);
  for (const message of messages.slice(2))
    expect(openNotification(message, key)).toMatchObject({
      state: "handled",
      collapse: alerts[0]?.collapse,
    });
  await expect.poll(async () => (await s.inbox(s.ada.sessionToken)).waiting).toEqual([]);
}, 30_000);
