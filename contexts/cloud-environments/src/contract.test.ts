import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  botArchivePageAad,
  botMigrationBundleAad,
  botPresenceSnapshotAad,
  botReadArchivePagePath,
  botReadSnapshotAad,
  buildOAuthCallbackRedirect,
  CLOUD_PLAN_TIERS,
  cloudPlanTierSchema,
  cloudUsageSummarySchema,
  decryptE2eJson,
  DEFAULT_PLAN_LIMITS_SECONDS,
  encryptE2eJson,
  generateIngressKeyPair,
  generateSnapshotKey,
  isIngressPublicKey,
  migrationStagePath,
  openWebhookPayload,
  readBotPresenceSnapshotPath,
  readBotReadArchivePagePath,
  readBotReadSnapshotPath,
  readCloudEnvironmentPath,
  readMigrationStagePath,
  readWebhookIngressToken,
  readWebhookRoutePath,
  sealWebhookPayload,
  sha256Hex,
  snapshotReadToken,
  updateCloudPlanRequestSchema,
} from "./contract.ts";

describe("X25519 sealed-box webhook encryption", () => {
  test("seals headers and body in memory and decrypts back with the matching private key", async () => {
    const keys = await generateIngressKeyPair();
    assert.equal(isIngressPublicKey(keys.publicKey), true);

    const routeId = "11111111-1111-4111-8111-111111111111";
    const secretPayload = JSON.stringify({
      action: "opened",
      secretNote: "SENSITIVE_WEBHOOK_BODY_9911",
    });
    const plaintext = {
      method: "POST" as const,
      path: "/wh/secret-token-value",
      query: "?delivery=42",
      headers: {
        "x-hub-signature-256": "sha256=super-secret-hmac-signature",
        "x-github-event": "issues",
      },
      bodyBase64: Buffer.from(secretPayload, "utf8").toString("base64"),
      receivedAt: 1_765_000_000_000,
    };

    const box = await sealWebhookPayload({
      ingressPublicKey: keys.publicKey,
      routeId,
      payload: plaintext,
    });

    // Ciphertext and ephemeral key must not contain any plaintext substring.
    const serialized = JSON.stringify(box);
    assert.equal(box.version, 1);
    assert.equal(isIngressPublicKey(box.epk), true);
    assert.doesNotMatch(serialized, /SENSITIVE_WEBHOOK_BODY_9911/);
    assert.doesNotMatch(serialized, /super-secret-hmac-signature/);
    assert.doesNotMatch(serialized, /x-github-event/);

    const opened = await openWebhookPayload({
      privateKey: keys.privateKey,
      ingressPublicKey: keys.publicKey,
      routeId,
      box,
    });
    assert.deepEqual(opened, plaintext);
  });

  test("rejects decryption with wrong private key or wrong routeId context", async () => {
    const recipient = await generateIngressKeyPair();
    const attacker = await generateIngressKeyPair();
    const routeId = "22222222-2222-4222-8222-222222222222";

    const box = await sealWebhookPayload({
      ingressPublicKey: recipient.publicKey,
      routeId,
      payload: {
        method: "POST",
        path: "/wh/tok",
        query: "",
        headers: { "content-type": "application/json" },
        bodyBase64: Buffer.from("{}", "utf8").toString("base64"),
        receivedAt: 1_765_000_000_000,
      },
    });

    await assert.rejects(() =>
      openWebhookPayload({
        privateKey: attacker.privateKey,
        ingressPublicKey: attacker.publicKey,
        routeId,
        box,
      }),
    );

    await assert.rejects(() =>
      openWebhookPayload({
        privateKey: recipient.privateKey,
        ingressPublicKey: recipient.publicKey,
        routeId: "33333333-3333-4333-8333-333333333333",
        box,
      }),
    );
  });
});

describe("path matchers and token hashing", () => {
  test("parses webhook ingress tokens, cloud environment routes, and snapshot paths", async () => {
    assert.equal(readWebhookIngressToken("/wh/abc_123-XYZ987654321"), "abc_123-XYZ987654321");
    assert.equal(readWebhookIngressToken("/wh/short"), undefined);
    assert.equal(readWebhookIngressToken("/wh/has/slash"), undefined);

    const envId = "44444444-4444-4444-8444-444444444444";
    assert.deepEqual(readCloudEnvironmentPath(`/v1/cloud/environments/${envId}`), {
      environmentId: envId,
      action: "status",
    });
    assert.deepEqual(readCloudEnvironmentPath(`/v1/cloud/environments/${envId}/wake`), {
      environmentId: envId,
      action: "wake",
    });
    assert.deepEqual(readCloudEnvironmentPath(`/v1/cloud/environments/${envId}/hibernate`), {
      environmentId: envId,
      action: "hibernate",
    });
    assert.deepEqual(readCloudEnvironmentPath(`/v1/cloud/environments/${envId}/heartbeat`), {
      environmentId: envId,
      action: "heartbeat",
    });
    assert.deepEqual(readCloudEnvironmentPath(`/v1/cloud/environments/${envId}/migration-export`), {
      environmentId: envId,
      action: "migration-export",
    });
    assert.equal(readCloudEnvironmentPath("/v1/cloud/environments/not-a-uuid/wake"), undefined);

    const routeId = "55555555-5555-4555-8555-555555555555";
    assert.deepEqual(readWebhookRoutePath(`/v1/webhooks/routes/${routeId}/repoint`), {
      routeId,
      action: "repoint",
    });
    assert.deepEqual(readWebhookRoutePath(`/v1/webhooks/routes/${routeId}`), {
      routeId,
      action: "delete",
    });

    assert.equal(readBotPresenceSnapshotPath(`/v1/environments/${envId}/bot-presence`), envId);
    assert.deepEqual(
      readBotReadSnapshotPath(`/v1/environments/${envId}/bots/bot_alpha/read-snapshot`),
      {
        environmentId: envId,
        botId: "bot_alpha",
      },
    );

    const digest = await sha256Hex("webhook-token-example");
    assert.match(digest, /^[0-9a-f]{64}$/);
  });
});

describe("stateless OAuth callback redirector", () => {
  const web = "https://web.test";
  /** A state as `sigo-connectors` writes it. */
  const stateFor = (target: string) => `random_part-1.${Buffer.from(target).toString("base64url")}`;
  const redirect = (params: Record<string, string>, webOrigin: string | undefined = web) =>
    buildOAuthCallbackRedirect({ webOrigin, searchParams: new URLSearchParams(params) });

  test("hands the answer to the app that started the sign-in, in the fragment", () => {
    for (const target of [
      "https://web.test/oauth/callback?service=https%3A%2F%2Fapi.test",
      "http://127.0.0.1:4173/oauth/callback",
      "sigo://oauth/callback",
      "sh.sigo.desktop://oauth/callback",
    ]) {
      const state = stateFor(target);
      const result = redirect({ code: "code-1", state, iss: "https://mcp.example" });
      assert.deepEqual(result, {
        ok: true,
        location: `${target}#code=code-1&state=${state}&iss=https%3A%2F%2Fmcp.example`,
      });
    }
    const state = stateFor("sh.sigo.desktop://oauth/callback");
    assert.deepEqual(redirect({ error: "access_denied", error_description: "words", state }), {
      ok: true,
      location: `sh.sigo.desktop://oauth/callback#state=${state}&error=access_denied`,
    });
  });

  test("rejects a state that leads outside Sigo", () => {
    for (const target of [
      "https://evil.example/steal",
      "https://web.test.evil.example/",
      "https://user@web.test/",
      "https://web.test/#fragment",
      "javascript:alert(1)",
      "",
    ])
      assert.deepEqual(redirect({ code: "stolen", state: stateFor(target) }), {
        ok: false,
        error: "invalid_redirect",
      });
    assert.deepEqual(redirect({ code: "stolen", state: "random.%%%" }), {
      ok: false,
      error: "invalid_redirect",
    });
  });

  test("a state that names no app ends on the Web", () => {
    assert.deepEqual(redirect({ error: "server_error" }), {
      ok: true,
      location: "https://web.test/oauth/callback#error=server_error",
    });
    assert.deepEqual(redirect({ state: stateFor(`${web}/oauth/callback`) }), {
      ok: false,
      error: "invalid_request",
    });
  });
});

describe("E2E snapshot and migration bundle encryption", () => {
  test("encrypts and decrypts JSON payloads with AES-256-GCM and AAD binding", async () => {
    const key = generateSnapshotKey();
    const envId = "44444444-4444-4444-8444-444444444444";
    const aad = botReadSnapshotAad(envId, "bot_iris", 3);
    const payload = {
      bot: { id: "bot_iris", name: "Iris" },
      secretConversation: "TOP_SECRET_BOT_CONVERSATION_XYZ",
    };

    const ciphertext = await encryptE2eJson({
      keyBase64Url: key.keyBase64Url,
      aad,
      payload,
    });
    assert.doesNotMatch(ciphertext, /TOP_SECRET_BOT_CONVERSATION_XYZ/);
    assert.doesNotMatch(ciphertext, /bot_iris/);

    const decrypted = await decryptE2eJson({
      keyBase64Url: key.keyBase64Url,
      aad,
      ciphertext,
    });
    assert.deepEqual(decrypted, payload);

    // Wrong key or mismatched AAD must fail closed.
    const otherKey = generateSnapshotKey();
    await assert.rejects(() =>
      decryptE2eJson({ keyBase64Url: otherKey.keyBase64Url, aad, ciphertext }),
    );
    await assert.rejects(() =>
      decryptE2eJson({
        keyBase64Url: key.keyBase64Url,
        aad: botReadSnapshotAad(envId, "bot_iris", 4),
        ciphertext,
      }),
    );
    assert.notEqual(
      botPresenceSnapshotAad(envId, 1),
      botArchivePageAad(envId, "bot_iris", "page-1-50"),
    );
    assert.match(
      botMigrationBundleAad("11111111-1111-4111-8111-111111111111", envId, envId, "bot_iris"),
      /migration/,
    );
  });

  test("parses R2 archive page and migration staging paths", () => {
    const envId = "44444444-4444-4444-8444-444444444444";
    const archivePath = botReadArchivePagePath(envId, "bot_iris", "page-1-40");
    assert.deepEqual(readBotReadArchivePagePath(archivePath), {
      environmentId: envId,
      botId: "bot_iris",
      pageId: "page-1-40",
    });
    assert.equal(
      readBotReadArchivePagePath(
        `/v1/environments/${envId}/bots/bot_iris/read-snapshot/pages/bad/slash`,
      ),
      undefined,
    );

    const migrationId = "66666666-6666-4666-8666-666666666666";
    assert.equal(readMigrationStagePath(migrationStagePath(migrationId)), migrationId);
    assert.equal(readMigrationStagePath("/v1/cloud/migrations/not-a-uuid"), undefined);
  });
});

describe("daily cloud plan and usage contract (ADR-0046)", () => {
  test("defines free, pro, and max tiers with 0h, 1h, and 4h daily limits and rejects trial", () => {
    assert.deepEqual(CLOUD_PLAN_TIERS, ["free", "pro", "max"]);
    assert.deepEqual(DEFAULT_PLAN_LIMITS_SECONDS, {
      free: 0,
      pro: 3600,
      max: 14_400,
    });
    assert.equal(cloudPlanTierSchema.safeParse("free").success, true);
    assert.equal(cloudPlanTierSchema.safeParse("pro").success, true);
    assert.equal(cloudPlanTierSchema.safeParse("max").success, true);
    assert.equal(cloudPlanTierSchema.safeParse("trial").success, false);
  });

  test("validates daily plan update requests and daily usage summaries without trial or month fields", () => {
    assert.deepEqual(updateCloudPlanRequestSchema.parse({ plan: "max", dailyLimitSeconds: 7200 }), {
      plan: "max",
      dailyLimitSeconds: 7200,
    });
    assert.equal(updateCloudPlanRequestSchema.safeParse({ plan: "trial" }).success, false);

    const parsed = cloudUsageSummarySchema.parse({
      accountId: "acc_1",
      day: "2026-12-11",
      plan: "pro",
      limitSeconds: 3600,
      usedSeconds: 1800,
      remainingSeconds: 1800,
      usageRatio: 0.5,
      warning80: false,
      exhausted: false,
      resetsAt: "2026-12-12T00:00:00.000Z",
      environments: [],
    });
    assert.equal(parsed.day, "2026-12-11");
    assert.equal("trialEnded" in parsed, false);
    assert.equal("month" in parsed, false);

    assert.equal(
      cloudUsageSummarySchema.safeParse({
        accountId: "acc_1",
        day: "2026-12",
        plan: "pro",
        limitSeconds: 3600,
        usedSeconds: 0,
        remainingSeconds: 3600,
        usageRatio: 0,
        warning80: false,
        exhausted: false,
        resetsAt: "2026-12-12T00:00:00.000Z",
        environments: [],
      }).success,
      false,
    );
  });
});

test("the snapshot read token matches the Rust host", async () => {
  // Computed outside this repository; the same vector is in crates/sigo-bots/src/snapshots/crypto.rs.
  assert.equal(
    await snapshotReadToken("A".repeat(43), "env-1"),
    "OSt16I6jOEuv9NheisnD_uCLpqOP9tMcniNM2L8zDlo",
  );
});
