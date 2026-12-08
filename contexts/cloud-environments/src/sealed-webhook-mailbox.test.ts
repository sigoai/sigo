import assert from "node:assert/strict";

import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { describe, test } from "vitest";

import { generateIngressKeyPair, openWebhookPayload, sealWebhookPayload } from "./contract.ts";
import { SealedWebhookMailbox } from "./infrastructure/sealed-webhook-mailbox.ts";

describe("SealedWebhookMailbox", () => {
  test("stores only ciphertext, increments queuedCount, delivers FIFO, and acknowledges idempotently", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const mailbox = new SealedWebhookMailbox(store);
      const keys = await generateIngressKeyPair();
      const routeId = "11111111-1111-4111-8111-111111111111";

      assert.equal(mailbox.queuedCount(), 0);

      const box1 = await sealWebhookPayload({
        ingressPublicKey: keys.publicKey,
        routeId,
        payload: {
          method: "POST",
          path: "/wh/secret-1",
          query: "",
          headers: { "x-secret-header": "TOP_SECRET_HMAC_1" },
          bodyBase64: Buffer.from("PLAINTEXT_BODY_ONE", "utf8").toString("base64"),
          receivedAt: 1_765_000_000_001,
        },
      });
      const box2 = await sealWebhookPayload({
        ingressPublicKey: keys.publicKey,
        routeId,
        payload: {
          method: "POST",
          path: "/wh/secret-1",
          query: "",
          headers: { "x-secret-header": "TOP_SECRET_HMAC_2" },
          bodyBase64: Buffer.from("PLAINTEXT_BODY_TWO", "utf8").toString("base64"),
          receivedAt: 1_765_000_000_002,
        },
      });

      const d1 = {
        deliveryId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        routeId,
        botId: "bot-1",
        receivedAt: 1_765_000_000_001,
        box: box1,
      };
      const d2 = {
        deliveryId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        routeId,
        botId: "bot-1",
        receivedAt: 1_765_000_000_002,
        box: box2,
      };

      assert.equal(mailbox.enqueue(d1), 1);
      // Duplicate deliveryId is idempotent.
      assert.equal(mailbox.enqueue(d1), 1);
      assert.equal(mailbox.enqueue(d2), 2);
      assert.equal(mailbox.queuedCount(), 2);

      // Verify raw SQLite rows contain zero plaintext strings.
      const rawRows = store.all("SELECT * FROM webhook_mailbox");
      const rawDump = JSON.stringify(rawRows);
      assert.doesNotMatch(rawDump, /TOP_SECRET_HMAC/);
      assert.doesNotMatch(rawDump, /PLAINTEXT_BODY/);

      const pending = mailbox.listPending();
      assert.equal(pending.length, 2);
      assert.equal(pending[0]?.deliveryId, d1.deliveryId);
      assert.equal(pending[1]?.deliveryId, d2.deliveryId);

      // Decrypt delivered box back to original plaintext.
      const first = pending[0];
      assert.ok(first);
      const opened1 = await openWebhookPayload({
        privateKey: keys.privateKey,
        ingressPublicKey: keys.publicKey,
        routeId,
        box: first.box,
      });
      assert.equal(
        Buffer.from(opened1.bodyBase64, "base64").toString("utf8"),
        "PLAINTEXT_BODY_ONE",
      );

      // Acknowledge delivery 1.
      assert.deepEqual(mailbox.acknowledge(d1.deliveryId), { acknowledged: true, queuedCount: 1 });
      // Repeating ack is idempotent.
      assert.deepEqual(mailbox.acknowledge(d1.deliveryId), { acknowledged: false, queuedCount: 1 });
      assert.equal(mailbox.listPending().length, 1);
      assert.equal(mailbox.listPending()[0]?.deliveryId, d2.deliveryId);
    } finally {
      store.close();
    }
  });
});
