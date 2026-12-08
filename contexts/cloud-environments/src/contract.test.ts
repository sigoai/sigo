import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  botArchivePageAad,
  botMigrationBundleAad,
  botPresenceSnapshotAad,
  botReadArchivePagePath,
  botReadSnapshotAad,
  buildOAuthCallbackRedirect,
  decryptE2eJson,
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
  test("forwards code and state in URL fragment only to allowlisted origins", () => {
    const webResult = buildOAuthCallbackRedirect({
      webOrigin: "https://web.test",
      searchParams: new URLSearchParams({
        code: "oauth-code-123",
        state: "csrf-state-xyz",
        return_to: "https://web.test/connectors/callback",
      }),
    });
    assert.equal(webResult.ok, true);
    if (webResult.ok) {
      assert.equal(
        webResult.location,
        "https://web.test/connectors/callback#code=oauth-code-123&state=csrf-state-xyz",
      );
    }

    const mobileResult = buildOAuthCallbackRedirect({
      webOrigin: "https://web.test",
      searchParams: new URLSearchParams({
        code: "mob-code",
        state: "mob-state",
        return_to: "sigo://connectors/oauth",
      }),
    });
    assert.equal(mobileResult.ok, true);
    if (mobileResult.ok) {
      assert.equal(mobileResult.location, "sigo://connectors/oauth#code=mob-code&state=mob-state");
    }

    const desktopResult = buildOAuthCallbackRedirect({
      webOrigin: "https://web.test",
      searchParams: new URLSearchParams({
        error: "access_denied",
        error_description: "user cancelled",
        state: "desk-state",
        return_to: "sh.sigo.desktop:/connectors/oauth",
      }),
    });
    assert.equal(desktopResult.ok, true);
    if (desktopResult.ok) {
      assert.equal(
        desktopResult.location,
        "sh.sigo.desktop:/connectors/oauth#state=desk-state&error=access_denied&error_description=user+cancelled",
      );
    }
  });

  test("rejects open redirect targets outside allowlist", () => {
    const rejected = buildOAuthCallbackRedirect({
      webOrigin: "https://web.test",
      searchParams: new URLSearchParams({
        code: "stolen",
        state: "s1",
        return_to: "https://evil.example/steal",
      }),
    });
    assert.deepEqual(rejected, { ok: false, error: "invalid_redirect" });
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
