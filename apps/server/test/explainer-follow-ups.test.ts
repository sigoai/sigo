import { generateKeyPairSync, sign as signP256 } from "node:crypto";

import {
  followUpHash,
  followUpSigningBytes,
  normalizeFollowUpSignature,
} from "@sigo/explainers/contract";
import type { FollowUpIntent, SignedFollowUp } from "@sigo/explainers/contract";
import { linkEnvironment } from "@sigo/relay/server";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { openDatabase } from "../src/database.ts";
import { createTestAccount, createTestSession } from "./accounts.ts";
import { signEnvRequest } from "./cloud-environment-helpers.ts";
import { createEnvironment } from "./environments.ts";
import { startService, type TestService } from "./service.ts";

const base = "/v1/explainers";
const sourceNote = "Based on the current synchronization contract.";
const html = "<!doctype html><p>Changes are recorded in sequence.</p>";
let service: TestService | undefined;

afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

const authorization = (token: string) => ({ Authorization: `Bearer ${token}` });

it("lists the follow-up queue only to the owner of the Explainer", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const other = await createTestAccount(db);
  const published = await service.fetch(base, {
    method: "POST",
    headers: { ...authorization(owner.sessionToken), "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Sync", html, sourceNote }),
  });
  expect(published.status).toBe(201);
  const { id } = z.object({ id: z.uuid() }).parse(await published.json());
  const path = `${base}/${id}/follow-ups`;
  const owned = await service.fetch(path, { headers: authorization(owner.sessionToken) });
  expect(owned.status).toBe(200);
  expect(await owned.json()).toEqual({ items: [] });
  const denied = await service.fetch(path, { headers: authorization(other.sessionToken) });
  expect(denied.status).toBe(404);
  const missing = await service.fetch(`${base}/${crypto.randomUUID()}/follow-ups`, {
    headers: authorization(other.sessionToken),
  });
  expect(await denied.text()).toBe(await missing.text());
  expect((await service.fetch(path)).status).toBe(401);
});

it("queues one signed question across retries and devices, then retargets and withdraws it", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const secondDevice = await createTestSession(db, owner.accountId);
  const firstComputer = crypto.randomUUID();
  const secondEnvironment = createEnvironment();
  const secondComputer = secondEnvironment.id;
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const publicKey = keys.publicKey.export({ format: "jwk" });
  const coordinates = z.object({ x: z.string(), y: z.string() }).parse(publicKey);
  const environmentKey = Buffer.concat([
    Buffer.of(4),
    Buffer.from(coordinates.x, "base64url"),
    Buffer.from(coordinates.y, "base64url"),
  ]).toString("base64url");
  for (const [environmentId, key] of [
    [firstComputer, environmentKey],
    [secondComputer, secondEnvironment.publicKey],
  ] as const) {
    expect(
      await linkEnvironment(openDatabase(db), {
        environmentId,
        accountId: owner.accountId,
        publicKey: key,
        origin: { kind: "cloud" },
      }),
    ).toBe("linked");
  }
  function post(path: string, body: unknown, token = owner.sessionToken) {
    return service!.fetch(path, {
      method: "POST",
      headers: { ...authorization(token), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  const repository = { root: "/repo", identity: "a".repeat(64), commit: "b".repeat(40) };
  const published = await post(base, {
    title: "Sync",
    html,
    sourceNote,
    origin: {
      environmentId: firstComputer,
      repository,
      conversation: { agent: "codex", id: "test-thread" },
    },
  });
  const { id } = z.object({ id: z.uuid() }).parse(await published.json());
  const followUpId = crypto.randomUUID();
  const intent: FollowUpIntent = {
    id,
    followUpId,
    version: 1,
    revision: 1,
    environmentId: firstComputer,
    htmlDigest: await followUpHash(html),
    sourceNoteDigest: await followUpHash(sourceNote),
    anchor: {
      kind: "text",
      path: "/p[1]",
      start: 12,
      end: 20,
      quote: "recorded",
      prefix: "Changes are ",
      suffix: " in sequence.",
      uniqueAtCapture: true,
    },
    question: "Can a cursor skip any changes?",
  };
  function sign(input: FollowUpIntent & Pick<SignedFollowUp, "launch">) {
    const bytes = signP256("sha256", followUpSigningBytes(owner.accountId, input), {
      key: keys.privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return {
      ...input,
      publicKey,
      signature: normalizeFollowUpSignature(new Uint8Array(bytes).buffer),
    };
  }
  const path = `${base}/${id}/follow-ups`;
  const list = () => service!.fetch(base, { headers: authorization(owner.sessionToken) });
  const index = z.object({ items: z.array(z.object({ id: z.uuid(), lastUsedAt: z.number() })) });
  const prior = index.parse(await (await list()).json()).items.find((item) => item.id === id);
  expect(prior).toBeDefined();
  const payload = sign(intent);
  for (const tampered of [
    { ...payload, question: "Another question" },
    { ...payload, environmentId: secondComputer },
    { ...payload, anchor: { ...intent.anchor, path: "/p[2]" } },
    sign({ ...intent, htmlDigest: await followUpHash("different page") }),
    sign({ ...intent, sourceNoteDigest: await followUpHash("different note") }),
  ]) {
    const denied = await post(path, tampered);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "INVALID_FOLLOW_UP_PROOF" });
  }
  const unlinked = await post(path, sign({ ...intent, environmentId: crypto.randomUUID() }));
  expect(unlinked.status).toBe(403);
  expect(await unlinked.json()).toMatchObject({ code: "COMPUTER_UNAVAILABLE" });
  const [first, duplicate] = await Promise.all([post(path, payload), post(path, sign(intent))]);
  expect(first.status).toBe(201);
  expect(duplicate.status).toBe(201);
  const stored = await first.json();
  expect(await duplicate.json()).toEqual(stored);
  expect(stored).toMatchObject({ ...intent, status: "waiting" });
  expect(stored).not.toHaveProperty("signature");
  expect((await post(path, sign({ ...intent, question: "Another question" }))).status).toBe(409);
  const read = await service.fetch(path, { headers: authorization(secondDevice) });
  expect(await read.json()).toEqual({ items: [stored] });
  const retargetPath = `${path}/${followUpId}/retarget`;
  const changed = { ...intent, revision: 2, environmentId: secondComputer };
  expect(
    (await post(retargetPath, sign({ ...changed, question: "A changed question" }))).status,
  ).toBe(409);
  const launch = {
    capability: crypto.randomUUID(),
    repositoryIdentity: repository.identity,
    commit: repository.commit,
    agent: "codex" as const,
  };
  const v2 = sign({ ...changed, launch });
  expect(
    (await post(retargetPath, { ...v2, launch: { ...launch, agent: "claude-code" } })).status,
  ).toBe(403);
  expect(
    (await post(retargetPath, sign({ ...changed, launch: { ...launch, commit: "c".repeat(40) } })))
      .status,
  ).toBe(403);
  const retargeted = await post(retargetPath, v2, secondDevice);
  expect((await post(retargetPath, sign({ ...changed, revision: 3 }))).status).toBe(409);
  expect(retargeted.status).toBe(200);
  const retargetedBody = await retargeted.json();
  expect(retargetedBody).toMatchObject({
    ...changed,
    status: "waiting",
    requiresRetargetAuthorization: true,
  });
  expect(retargetedBody).not.toHaveProperty("launch");
  const pulled = await service.fetch(`/v1/explainers/delivery/${secondComputer}/pull`, {
    method: "POST",
    headers: {
      Authorization: signEnvRequest(
        secondEnvironment,
        "POST",
        `/v1/explainers/delivery/${secondComputer}/pull`,
        "{}",
      ),
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  expect(pulled.status).toBe(200);
  expect(await pulled.json()).toMatchObject({
    job: { intent: { followUpId, revision: 2, launch } },
  });
  const withdrawPath = `${path}/${followUpId}/withdraw`;
  expect((await post(withdrawPath, { revision: 1 })).status).toBe(409);
  const withdrawn = await post(withdrawPath, { revision: 2 });
  expect(withdrawn.status).toBe(200);
  expect(await withdrawn.json()).toMatchObject({ ...changed, status: "withdrawn" });
  const retry = await post(path, payload);
  expect(await retry.json()).toMatchObject({ ...changed, status: "withdrawn" });
  const used = index.parse(await (await list()).json()).items.find((item) => item.id === id);
  expect(used?.lastUsedAt).toBeGreaterThan(prior?.lastUsedAt ?? 0);
  const deleted = await service.fetch(`${base}/${id}`, {
    method: "DELETE",
    headers: authorization(owner.sessionToken),
  });
  expect(deleted.status).toBe(200);
  const { deletedAt } = z.object({ deletedAt: z.number() }).parse(await deleted.json());
  expect((await service.fetch(path, { headers: authorization(owner.sessionToken) })).status).toBe(
    404,
  );
  expect((await post(path, payload)).status).toBe(404);
  expect((await post(`${base}/${id}/restore`, { deletedAt })).status).toBe(200);
  const recovered = await service.fetch(path, { headers: authorization(owner.sessionToken) });
  expect(await recovered.json()).toMatchObject({ items: [{ ...changed, status: "withdrawn" }] });
});

it("delivers one signed attempt only to its linked Computer and fences the result", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const db = openDatabase(await service.d1());
  const owner = await createTestAccount(db.$client);
  const target = createEnvironment();
  const other = createEnvironment();
  for (const environment of [target, other]) {
    expect(
      await linkEnvironment(db, {
        environmentId: environment.id,
        accountId: owner.accountId,
        publicKey: environment.publicKey,
        origin: { kind: "cloud" },
      }),
    ).toBe("linked");
  }
  function post(path: string, value: unknown, auth = authorization(owner.sessionToken)) {
    return service!.fetch(path, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(value),
    });
  }
  function delivery(environment: typeof target, operation: string, value: unknown) {
    const path = `${base}/delivery/${environment.id}/${operation}`;
    return post(path, value, {
      Authorization: signEnvRequest(environment, "POST", path, JSON.stringify(value)),
    });
  }
  const published = await post(base, { title: "Sync", html, sourceNote });
  expect(published.status).toBe(201);
  const { id } = z.object({ id: z.uuid() }).parse(await published.json());
  const followUpId = crypto.randomUUID();
  const intent: FollowUpIntent = {
    id,
    followUpId,
    revision: 1,
    version: 1,
    environmentId: target.id,
    htmlDigest: await followUpHash(html),
    sourceNoteDigest: await followUpHash(sourceNote),
    anchor: {
      kind: "text",
      path: "/p[1]",
      start: 12,
      end: 20,
      quote: "recorded",
      prefix: "Changes are ",
      suffix: " in sequence.",
      uniqueAtCapture: true,
    },
    question: "Can the cursor skip changes?",
  };
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const signed = {
    ...intent,
    publicKey: keys.publicKey.export({ format: "jwk" }),
    signature: normalizeFollowUpSignature(
      new Uint8Array(
        signP256("sha256", followUpSigningBytes(owner.accountId, intent), {
          key: keys.privateKey,
          dsaEncoding: "ieee-p1363",
        }),
      ).buffer,
    ),
  };
  const ownerPath = `${base}/${id}/follow-ups`;
  expect((await post(ownerPath, signed)).status).toBe(201);

  expect((await post(`${base}/delivery/${target.id}/pull`, {})).status).toBe(401);
  expect(await (await delivery(other, "pull", {})).json()).toEqual({ job: null });
  const pulled = await delivery(target, "pull", {});
  expect(pulled.status).toBe(200);
  expect(await pulled.json()).toMatchObject({ job: { intent: signed, html, sourceNote } });

  const claim = { id, followUpId, revision: 1, attempt: crypto.randomUUID() };
  expect((await delivery(other, "claim", claim)).status).toBe(409);
  expect((await delivery(target, "claim", claim)).status).toBe(200);
  expect((await delivery(target, "claim", claim)).status).toBe(200);
  expect((await delivery(target, "claim", { ...claim, attempt: crypto.randomUUID() })).status).toBe(
    409,
  );
  expect((await post(`${ownerPath}/${followUpId}/withdraw`, { revision: 1 })).status).toBe(409);
  expect(await (await delivery(target, "pull", {})).json()).toEqual({ job: null });

  const outcome = { ...claim, state: "answered", answer: "The cursor is monotonic." };
  expect((await delivery(other, "outcome", outcome)).status).toBe(409);
  expect((await delivery(target, "outcome", outcome)).status).toBe(200);
  expect((await delivery(target, "outcome", outcome)).status).toBe(200);
  expect(
    (await delivery(target, "outcome", { ...outcome, answer: "A different answer" })).status,
  ).toBe(409);
  const revised = { ...claim, state: "revision", version: 2 };
  expect((await delivery(target, "outcome", revised)).status).toBe(409);
  const unrelated = await post(base, { id, title: "Unrelated edit", html, sourceNote });
  expect(unrelated.status).toBe(201);
  expect((await delivery(target, "outcome", revised)).status).toBe(409);
  const linked = await post(base, {
    id,
    publishId: claim.attempt,
    title: "Follow-up clarification",
    html,
    sourceNote,
  });
  expect(linked.status).toBe(201);
  expect(await linked.json()).toMatchObject({ id, version: 3 });
  expect((await delivery(other, "outcome", { ...revised, version: 3 })).status).toBe(409);
  expect((await delivery(target, "outcome", { ...revised, version: 3 })).status).toBe(200);
  expect((await delivery(target, "outcome", { ...revised, version: 3 })).status).toBe(200);
  const read = await service.fetch(ownerPath, { headers: authorization(owner.sessionToken) });
  expect(await read.json()).toMatchObject({
    items: [
      {
        followUpId,
        status: "answered",
        responder: "new-agent",
        answer: outcome.answer,
        publishedVersion: 3,
      },
    ],
  });
});

it("records original-conversation responder, needs-you clarification, owner reply turns, and read state", async () => {
  service = await startService({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const db = openDatabase(await service.d1());
  const owner = await createTestAccount(db.$client);
  const target = createEnvironment();
  const otherComputer = createEnvironment();
  expect(
    await linkEnvironment(db, {
      environmentId: target.id,
      accountId: owner.accountId,
      publicKey: target.publicKey,
      origin: { kind: "cloud" },
    }),
  ).toBe("linked");
  expect(
    await linkEnvironment(db, {
      environmentId: otherComputer.id,
      accountId: owner.accountId,
      publicKey: otherComputer.publicKey,
      origin: { kind: "cloud" },
    }),
  ).toBe("linked");
  function post(path: string, value: unknown, auth = authorization(owner.sessionToken)) {
    return service!.fetch(path, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(value),
    });
  }
  function delivery(operation: string, value: unknown) {
    const path = `${base}/delivery/${target.id}/${operation}`;
    return post(path, value, {
      Authorization: signEnvRequest(target, "POST", path, JSON.stringify(value)),
    });
  }
  const published = await post(base, {
    title: "Wake on LAN",
    html,
    sourceNote,
    origin: {
      environmentId: target.id,
      terminal: { coreId: "local", address: "t1" },
      conversation: { agent: "claude-code", id: "session-1234" },
      repository: { root: "/repo", identity: "a".repeat(64), commit: "b".repeat(40) },
    },
  });
  expect(published.status).toBe(201);
  const { id } = z.object({ id: z.uuid() }).parse(await published.json());
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const publicKey = keys.publicKey.export({ format: "jwk" });
  const followUpId = crypto.randomUUID();
  const baseIntent: FollowUpIntent = {
    id,
    followUpId,
    revision: 1,
    version: 1,
    environmentId: target.id,
    htmlDigest: await followUpHash(html),
    sourceNoteDigest: await followUpHash(sourceNote),
    anchor: {
      kind: "text",
      path: "/p[1]",
      start: 12,
      end: 20,
      quote: "recorded",
      prefix: "Changes are ",
      suffix: " in sequence.",
      uniqueAtCapture: true,
    },
    question: "Can it wake the Mac?",
  };
  function signIntent(
    intent: FollowUpIntent,
    expectedResponder?: "original-conversation" | "new-agent",
  ) {
    const sig = signP256("sha256", followUpSigningBytes(owner.accountId, intent), {
      key: keys.privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return {
      ...intent,
      publicKey,
      signature: normalizeFollowUpSignature(new Uint8Array(sig).buffer),
      ...(expectedResponder && { expectedResponder }),
    };
  }
  const ownerPath = `${base}/${id}/follow-ups`;
  expect((await post(ownerPath, signIntent(baseIntent, "original-conversation"))).status).toBe(201);

  const attempt1 = crypto.randomUUID();
  const claim1 = { id, followUpId, revision: 1, attempt: attempt1 };
  expect((await delivery("claim", claim1)).status).toBe(200);
  expect(
    (
      await delivery("outcome", {
        ...claim1,
        state: "active",
        terminal: { coreId: "local", address: "t1" },
        responder: "original-conversation",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await delivery("outcome", {
        ...claim1,
        state: "needs-you",
        question: "   \n\t  ",
        responder: "original-conversation",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await delivery("outcome", {
        ...claim1,
        state: "needs-you",
        question: "Should the page explain how to turn it on?",
        choices: ["Add a short section", "Just a sentence"],
        responder: "original-conversation",
      })
    ).status,
  ).toBe(200);

  const afterClarify = await (
    await service.fetch(ownerPath, { headers: authorization(owner.sessionToken) })
  ).json();
  expect(afterClarify).toMatchObject({
    items: [
      {
        followUpId,
        status: "needs-you",
        responder: "original-conversation",
        expectedResponder: "original-conversation",
        answer: "Should the page explain how to turn it on?",
        choices: ["Add a short section", "Just a sentence"],
      },
    ],
  });

  // Owner replies with a signed revision 2; mismatched anchor, revision, or unlaunched non-origin computer is rejected.
  const badReply = signIntent({ ...baseIntent, revision: 1, question: "Just a sentence" });
  expect((await post(`${ownerPath}/${followUpId}/reply`, badReply)).status).toBe(409);
  const nonOriginReplyWithoutLaunch = signIntent({
    ...baseIntent,
    revision: 2,
    environmentId: otherComputer.id,
    question: "Try another computer without launch",
  });
  expect((await post(`${ownerPath}/${followUpId}/reply`, nonOriginReplyWithoutLaunch)).status).toBe(
    409,
  );

  const replyIntent: FollowUpIntent = {
    ...baseIntent,
    revision: 2,
    question: "Add a short section",
  };
  const replyResponse = await post(
    `${ownerPath}/${followUpId}/reply`,
    signIntent(replyIntent, "original-conversation"),
  );
  expect(replyResponse.status).toBe(200);
  expect(await replyResponse.json()).toMatchObject({
    followUpId,
    revision: 2,
    status: "waiting",
    question: "Add a short section",
    turns: [
      {
        question: "Can it wake the Mac?",
        answer: "Should the page explain how to turn it on?",
        kind: "needs-you",
        responder: "original-conversation",
      },
    ],
  });

  // Host pulls revision 2, claims it, and delivers the final answer via fallback new-agent.
  const pulled2 = await (await delivery("pull", {})).json();
  expect(pulled2).toMatchObject({
    job: { intent: { followUpId, revision: 2, question: "Add a short section" } },
  });
  const attempt2 = crypto.randomUUID();
  const claim2 = { id, followUpId, revision: 2, attempt: attempt2 };
  expect((await delivery("claim", claim2)).status).toBe(200);
  expect(
    (
      await delivery("outcome", {
        ...claim2,
        state: "answered",
        answer: "   \t\n ",
        responder: "new-agent",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await delivery("outcome", {
        ...claim2,
        state: "answered",
        answer: "Added a short Wake for network access section.",
        responder: "new-agent",
      })
    ).status,
  ).toBe(200);

  const readResp = await post(`${ownerPath}/${followUpId}/read`, {});
  expect(readResp.status).toBe(200);
  expect(await readResp.json()).toMatchObject({
    followUpId,
    revision: 2,
    status: "answered",
    responder: "new-agent",
    answer: "Added a short Wake for network access section.",
    readAt: expect.any(Number),
    turns: [
      {
        question: "Can it wake the Mac?",
        answer: "Should the page explain how to turn it on?",
        kind: "needs-you",
        responder: "original-conversation",
      },
    ],
  });
});
