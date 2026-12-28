import assert from "node:assert/strict";
import { createHash, randomUUID, sign } from "node:crypto";

import {
  CLOUD_ADMIN_SECRET_HEADER,
  generateIngressKeyPair,
  MAX_WEBHOOK_PAYLOAD_BYTES,
  openWebhookPayload,
  RELAY_WEBHOOK_ACK,
  RELAY_WEBHOOK_DELIVER,
  sealedWebhookDeliverySchema,
  sha256Hex,
} from "@sigo/cloud-environments/contract";
import { afterEach, describe, test } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { createEnvironment, link, unlink, type TestEnvironment } from "./environments.ts";
import { startService, TEST_CLOUD_ADMIN_SECRET, type TestService } from "./service.ts";

const WEB = "https://web.test";
const RELAY_PROTOCOL = "sigo-v2";

function signEnvRequest(
  environment: TestEnvironment,
  method: string,
  path: string,
  body: string,
  timestamp = Date.now(),
): string {
  const bodyDigest = createHash("sha256").update(body).digest("base64url");
  const message = `Sigo environment request v1\0${method}\0${path}\0${timestamp}\0${bodyDigest}`;
  const signature = sign("sha256", Buffer.from(message), {
    key: environment.signingKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `Sigo-Environment ${timestamp}.${signature}`;
}

interface HostDaemonSocket {
  next(): Promise<string>;
  send(message: string): void;
  close(): void;
}

async function connectHostDaemon(
  service: TestService,
  environment: TestEnvironment,
): Promise<HostDaemonSocket> {
  const path = `/v2/environments/${environment.id}/host?key=${environment.publicKey}`;
  const response = await service.dispatchRelay(path, {
    headers: {
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": RELAY_PROTOCOL,
      Origin: WEB,
    },
  });
  const ws = response.webSocket;
  assert.equal(response.status, 101);
  assert.ok(ws);
  const messages: string[] = [];
  const waiters: ((message: string) => void)[] = [];
  ws.addEventListener("message", ({ data }) => {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    if (text.startsWith("pool ")) return;
    const waiter = waiters.shift();
    if (waiter) waiter(text);
    else messages.push(text);
  });
  ws.accept();
  const next = () => {
    const queued = messages.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise<string>((resolve) => waiters.push(resolve));
  };
  const challenge = await next();
  assert.ok(challenge.startsWith("challenge "));
  const nonce = challenge.slice("challenge ".length);
  const proof = sign("sha256", Buffer.from(`Sigo relay v2 host\0${environment.id}\0${nonce}`), {
    key: environment.signingKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  ws.send(`proof ${proof}`);
  assert.equal(await next(), "ready");
  return {
    next,
    send: (msg) => ws.send(msg),
    close: () => ws.close(1000),
  };
}

describe("SealedWebhookMailbox ingress, zero-plaintext invariant, migration repointing, and stateless OAuth", () => {
  let service: TestService | undefined;

  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("isolates queued webhook deliveries from a replacement Account after relink", async () => {
    const running = await startService();
    service = running;
    const db = await running.d1();
    const owner = await createTestAccount(db);
    const replacement = await createTestAccount(db);
    const env = createEnvironment();
    const ingressKeyPair = await generateIngressKeyPair();
    const register = async (sessionToken: string, token: string) => {
      const routeId = randomUUID();
      const reply = await running.fetch("/v1/webhooks/routes", {
        method: "POST",
        headers: { Authorization: `Bearer ${sessionToken}` },
        body: JSON.stringify({
          routeId,
          botId: "bot-ops",
          environmentId: env.id,
          ingressPublicKey: ingressKeyPair.publicKey,
          tokenHash: await sha256Hex(token),
        }),
      });
      assert.equal(reply.status, 200);
      return routeId;
    };
    const ingress = (token: string) =>
      running.fetch(`/wh/${token}`, { method: "POST", body: "event" });
    const mailboxPath = `/v1/environments/${env.id}/webhooks`;
    const mailbox = async () => {
      const reply = await running.fetch(mailboxPath, {
        headers: { Authorization: signEnvRequest(env, "GET", mailboxPath, "") },
      });
      assert.equal(reply.status, 200);
      return (await reply.json()) as { queuedCount: number; deliveries: { routeId: string }[] };
    };

    assert.equal((await link(running, owner, env)).status, 200);
    const oldToken = "former_account_webhook_token_123456";
    const oldRoute = await register(owner.sessionToken, oldToken);
    const queued = await ingress(oldToken);
    assert.equal(queued.status, 202);
    const { deliveryId } = (await queued.json()) as { deliveryId: string };
    assert.equal((await unlink(running, owner, env.id)).status, 204);
    assert.equal((await ingress(oldToken)).status, 404);

    assert.equal((await link(running, owner, env)).status, 200);
    assert.deepEqual(
      (await mailbox()).deliveries.map(({ routeId }) => routeId),
      [oldRoute],
    );
    assert.equal((await unlink(running, owner, env.id)).status, 204);
    assert.equal((await link(running, replacement, env)).status, 200);
    assert.equal((await ingress(oldToken)).status, 404);
    assert.deepEqual(await mailbox(), { queuedCount: 0, deliveries: [] });

    const ackPath = `${mailboxPath}/${deliveryId}/ack`;
    const ack = await running.fetch(ackPath, {
      method: "POST",
      headers: { Authorization: signEnvRequest(env, "POST", ackPath, "") },
    });
    assert.equal(ack.status, 200);
    assert.deepEqual(await ack.json(), { acknowledged: false, queuedCount: 0 });

    const newToken = "replacement_account_webhook_token_123456";
    const newRoute = await register(replacement.sessionToken, newToken);
    assert.equal((await ingress(newToken)).status, 202);
    const hostDaemon = await connectHostDaemon(running, env);
    try {
      const frame = await hostDaemon.next();
      assert.ok(frame.startsWith(RELAY_WEBHOOK_DELIVER));
      const delivery = sealedWebhookDeliverySchema.parse(
        JSON.parse(frame.slice(RELAY_WEBHOOK_DELIVER.length)),
      );
      assert.equal(delivery.routeId, newRoute);
      assert.deepEqual(
        (await mailbox()).deliveries.map(({ routeId }) => routeId),
        [newRoute],
      );
    } finally {
      hostDaemon.close();
    }
  });

  test("seals webhooks in Worker memory, stores zero plaintext, delivers/acks over RelayConnector, and repoints atomically on migration", async () => {
    service = await startService({
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    const d1 = await service.d1();
    const account = await createTestAccount(d1);
    const envA = createEnvironment();
    const envB = createEnvironment();
    assert.equal((await link(service, account, envA, "env-a")).status, 200);
    assert.equal((await link(service, account, envB, "env-b")).status, 200);

    const authHeaders = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };

    assert.equal(
      (
        await service.fetch("/v1/cloud/plan", {
          method: "PUT",
          headers: {
            ...authHeaders,
            [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
          },
          body: JSON.stringify({ plan: "pro" }),
        })
      ).status,
      200,
    );

    // Provision envA as a Cloud environment so we verify webhook wake-up behavior too.
    assert.equal(
      (
        await service.fetch("/v1/cloud/environments", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ environmentId: envA.id, name: "env-a" }),
        })
      ).status,
      201,
    );

    const keysA = await generateIngressKeyPair();
    const keysB = await generateIngressKeyPair();
    const routeId = randomUUID();
    const webhookToken = "wh_tok_0123456789abcdef_secret";
    const tokenHash = await sha256Hex(webhookToken);

    const reg = await service.fetch("/v1/webhooks/routes", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        routeId,
        botId: "bot-ops",
        environmentId: envA.id,
        ingressPublicKey: keysA.publicKey,
        tokenHash,
      }),
    });
    assert.equal(reg.status, 200);

    // Send inbound webhook via hooks.<service>/wh/<token> host header.
    const secretHeader = "sha256=SECRET_HMAC_DIGEST_987654";
    const secretBody = JSON.stringify({
      event: "issue_opened",
      secretField: "SUPER_SECRET_WEBHOOK_PLAINTEXT_42",
    });
    const ingressRes = await service.miniflare.dispatchFetch(
      `https://hooks.service.test/wh/${webhookToken}?source=github`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Hub-Signature-256": secretHeader,
          "X-GitHub-Event": "issues",
        },
        body: secretBody,
      },
    );
    assert.equal(ingressRes.status, 202);
    const ingressJson = (await ingressRes.json()) as {
      accepted: boolean;
      deliveryId: string;
      queuedCount: number;
      wakeTriggered: boolean;
    };
    assert.equal(ingressJson.accepted, true);
    assert.equal(ingressJson.queuedCount, 1);
    assert.equal(ingressJson.wakeTriggered, true);

    // Unexhausted Cloud environment was woken by the inbound webhook.
    const cloudStatusA = (await (
      await service.fetch(`/v1/cloud/environments/${envA.id}`, {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      })
    ).json()) as { state: string };
    assert.equal(cloudStatusA.state, "running");

    // Zero-plaintext storage invariant across ALL D1 tables and R2!
    const allTables = await d1
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
      )
      .all<{ name: string }>();
    for (const table of allTables.results) {
      const rows = await d1.prepare(`SELECT * FROM "${table.name}"`).all();
      const dump = JSON.stringify(rows.results);
      assert.doesNotMatch(
        dump,
        /SECRET_HMAC_DIGEST_987654/,
        `D1 table ${table.name} leaked header`,
      );
      assert.doesNotMatch(
        dump,
        /SUPER_SECRET_WEBHOOK_PLAINTEXT_42/,
        `D1 table ${table.name} leaked body`,
      );
      assert.doesNotMatch(
        dump,
        new RegExp(webhookToken),
        `D1 table ${table.name} leaked raw token`,
      );
    }

    const r2 = await service.r2();
    const r2List = await r2.list();
    for (const obj of r2List.objects) {
      const text = await (await r2.get(obj.key))!.text();
      assert.doesNotMatch(text, /SECRET_HMAC_DIGEST_987654/);
      assert.doesNotMatch(text, /SUPER_SECRET_WEBHOOK_PLAINTEXT_42/);
    }

    // Host daemon connects over RelayConnector WebSocket and receives the sealed webhook immediately.
    const hostDaemonA = await connectHostDaemon(service, envA);
    const frame = await hostDaemonA.next();
    assert.ok(frame.startsWith(RELAY_WEBHOOK_DELIVER));
    // Raw wire frame itself must not contain plaintext.
    assert.doesNotMatch(frame, /SECRET_HMAC_DIGEST_987654/);
    assert.doesNotMatch(frame, /SUPER_SECRET_WEBHOOK_PLAINTEXT_42/);

    const delivered = sealedWebhookDeliverySchema.parse(
      JSON.parse(frame.slice(RELAY_WEBHOOK_DELIVER.length)),
    );
    assert.equal(delivered.deliveryId, ingressJson.deliveryId);
    assert.equal(delivered.routeId, routeId);
    assert.equal(delivered.botId, "bot-ops");

    // Host daemon unseals with its X25519 private key and recovers exact headers + body.
    const unsealed = await openWebhookPayload({
      privateKey: keysA.privateKey,
      ingressPublicKey: keysA.publicKey,
      routeId,
      box: delivered.box,
    });
    assert.equal(unsealed.headers["x-hub-signature-256"], secretHeader);
    assert.equal(unsealed.headers["x-github-event"], "issues");
    assert.equal(unsealed.query, "?source=github");
    assert.equal(Buffer.from(unsealed.bodyBase64, "base64").toString("utf8"), secretBody);

    // Host daemon acknowledges over WebSocket; mailbox clears cleanly.
    hostDaemonA.send(`${RELAY_WEBHOOK_ACK}${delivered.deliveryId}`);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const mailboxPath = `/v1/environments/${envA.id}/webhooks`;
    const drained = await service.fetch(mailboxPath, {
      method: "GET",
      headers: { Authorization: signEnvRequest(envA, "GET", mailboxPath, "") },
    });
    assert.equal(drained.status, 200);
    const drainedJson = (await drained.json()) as { queuedCount: number; deliveries: unknown[] };
    assert.equal(drainedJson.queuedCount, 0);
    assert.equal(drainedJson.deliveries.length, 0);
    hostDaemonA.close();

    // Atomic route repointing on Bot migration from envA -> envB (external webhook URL unchanged!).
    const repointRes = await service.fetch(`/v1/webhooks/routes/${routeId}/repoint`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        targetEnvironmentId: envB.id,
        targetIngressPublicKey: keysB.publicKey,
      }),
    });
    assert.equal(repointRes.status, 200);

    const postMigrationRes = await service.fetch(`/wh/${webhookToken}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Migration-Test": "migrated-1" },
      body: JSON.stringify({ migrated: true }),
    });
    assert.equal(postMigrationRes.status, 202);

    // Host daemon B connects and decrypts with keysB; keysA cannot decrypt it.
    const hostDaemonB = await connectHostDaemon(service, envB);
    const frameB = await hostDaemonB.next();
    assert.ok(frameB.startsWith(RELAY_WEBHOOK_DELIVER));
    const deliveredB = sealedWebhookDeliverySchema.parse(
      JSON.parse(frameB.slice(RELAY_WEBHOOK_DELIVER.length)),
    );
    const openedB = await openWebhookPayload({
      privateKey: keysB.privateKey,
      ingressPublicKey: keysB.publicKey,
      routeId,
      box: deliveredB.box,
    });
    assert.equal(openedB.headers["x-migration-test"], "migrated-1");
    assert.equal(
      Buffer.from(openedB.bodyBase64, "base64").toString("utf8"),
      JSON.stringify({ migrated: true }),
    );
    await assert.rejects(() =>
      openWebhookPayload({
        privateKey: keysA.privateKey,
        ingressPublicKey: keysA.publicKey,
        routeId,
        box: deliveredB.box,
      }),
    );
    hostDaemonB.close();
  });

  test("queues webhooks without waking when Cloud environment quota is 100% exhausted, and enforces payload size/unknown rejections", async () => {
    service = await startService({
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET },
    });
    const account = await createTestAccount(await service.d1());
    const env = createEnvironment();
    assert.equal((await link(service, account, env, "cloud-locked")).status, 200);

    const authHeaders = {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    };

    // Provision while on Pro, then move to Free (0s daily limit) -> immediately quota-exhausted.
    assert.equal(
      (
        await service.fetch("/v1/cloud/plan", {
          method: "PUT",
          headers: {
            ...authHeaders,
            [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
          },
          body: JSON.stringify({ plan: "pro" }),
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await service.fetch("/v1/cloud/environments", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ environmentId: env.id, name: "cloud-locked" }),
        })
      ).status,
      201,
    );
    const planRes = await service.fetch("/v1/cloud/plan", {
      method: "PUT",
      headers: {
        ...authHeaders,
        [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
      },
      body: JSON.stringify({ plan: "free", dailyLimitSeconds: 0 }),
    });
    assert.equal(planRes.status, 200);

    const keys = await generateIngressKeyPair();
    const routeId = randomUUID();
    const token = "wh_tok_quota_locked_1234567890";
    await service.fetch("/v1/webhooks/routes", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        routeId,
        botId: "bot-paused",
        environmentId: env.id,
        ingressPublicKey: keys.publicKey,
        tokenHash: await sha256Hex(token),
      }),
    });

    // Inbound webhook queues ciphertext WITHOUT waking the quota-exhausted Cloud environment!
    const res = await service.fetch(`/wh/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ping: true }),
    });
    assert.equal(res.status, 202);
    const body = (await res.json()) as { queuedCount: number; wakeTriggered: boolean };
    assert.equal(body.queuedCount, 1);
    assert.equal(body.wakeTriggered, false);

    // Upload presence snapshot, then verify BotPresenceSnapshot reports live queuedCount=1 without waking.
    const presencePath = `/v1/environments/${env.id}/bot-presence`;
    const presenceBody = JSON.stringify({
      snapshotSeq: 1,
      ciphertext: Buffer.from("LOCKED_ENV_PRESENCE_CIPHERTEXT").toString("base64url"),
      updatedAt: Date.now(),
    });
    assert.equal(
      (
        await service.fetch(presencePath, {
          method: "PUT",
          headers: {
            Authorization: signEnvRequest(env, "PUT", presencePath, presenceBody),
            "Content-Type": "application/json",
          },
          body: presenceBody,
        })
      ).status,
      200,
    );
    const presenceRes = await service.fetch(presencePath, {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(presenceRes.status, 200);
    const presence = (await presenceRes.json()) as {
      queuedCount: number;
      cloudState: string;
      quotaExhausted: boolean;
    };
    assert.equal(presence.queuedCount, 1);
    assert.equal(presence.cloudState, "hibernated");
    assert.equal(presence.quotaExhausted, true);

    const status = (await (
      await service.fetch(`/v1/cloud/environments/${env.id}`, {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      })
    ).json()) as { state: string };
    assert.equal(status.state, "hibernated");

    // Oversized webhook body (> 256 KiB) rejected fail-closed with 413.
    const oversized = await service.fetch(`/wh/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: "A".repeat(MAX_WEBHOOK_PAYLOAD_BYTES + 1),
    });
    assert.equal(oversized.status, 413);

    // Unknown token rejected with 404.
    const unknown = await service.fetch("/wh/unknown_token_value_123456789", {
      method: "POST",
      body: "{}",
    });
    assert.equal(unknown.status, 404);
  });

  test("stateless /oauth/callback bounces the answer in the URL fragment with zero persistence and rejects open redirects", async () => {
    service = await startService();
    const d1 = await service.d1();
    const stateFor = (target: string) => `state-abc.${Buffer.from(target).toString("base64url")}`;
    const state = stateFor("https://web.test/oauth/callback");

    const ok = await service.fetch(`/oauth/callback?code=SECRET_OAUTH_CODE_777&state=${state}`);
    assert.equal(ok.status, 302);
    assert.equal(
      ok.headers.get("Location"),
      `https://web.test/oauth/callback#code=SECRET_OAUTH_CODE_777&state=${state}`,
    );
    assert.equal(ok.headers.get("Cache-Control"), "no-store");
    assert.equal(ok.headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(ok.headers.getSetCookie().length, 0);

    // Verify ZERO persistence in D1 or R2!
    const tables = await d1
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
      )
      .all<{ name: string }>();
    for (const table of tables.results) {
      const rows = await d1.prepare(`SELECT * FROM "${table.name}"`).all();
      assert.doesNotMatch(JSON.stringify(rows.results), /SECRET_OAUTH_CODE_777/);
    }
    const r2List = await (await service.r2()).list();
    assert.equal(r2List.objects.length, 0);

    // Open redirect rejected fail-closed with 400.
    const openRedirect = await service.fetch(
      `/oauth/callback?code=stolen&state=${stateFor("https://evil.example/cb")}`,
    );
    assert.equal(openRedirect.status, 400);
  });

  test("publishes the document that names Sigo to other services, without an account", async () => {
    service = await startService();
    const reply = await service.fetch("/oauth/client.json");
    assert.equal(reply.status, 200);
    assert.match(reply.headers.get("Content-Type") ?? "", /^application\/json/);
    const origin = service.origin.origin;
    // The client id is the address of the document itself; services refuse any other.
    assert.deepEqual(await reply.json(), {
      client_id: `${origin}/oauth/client.json`,
      client_name: "Sigo",
      client_uri: "https://web.test",
      logo_uri: "https://web.test/apple-touch-icon.png",
      redirect_uris: [`${origin}/oauth/callback`],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    assert.equal((await service.fetch("/oauth/client.json", { method: "POST" })).status, 405);
  });
});
