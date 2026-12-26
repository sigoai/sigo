import { describe, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  botArchivePageAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
  encryptE2eJson,
  generateSnapshotKey,
} from "./contract.ts";
import { openSealedSnapshot } from "./sealed-snapshot.ts";

const environmentId = "env-1";
const botId = "bot-1";
const pageId = "page-1";

const anySchema = { parse: (value: unknown) => value };

async function seal(keyBase64Url: string, aad: string, payload: unknown) {
  return encryptE2eJson({ keyBase64Url, aad, payload });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("openSealedSnapshot", () => {
  test("returns null without fetching when the lease is already gone", async () => {
    const fetchEnvelope = vi.fn(async () => ({ ciphertext: "x" }));
    const result = await openSealedSnapshot({
      live: () => false,
      loadKey: () => "unused",
      fetchEnvelope,
      aad: () => "aad",
      schema: anySchema,
    });
    expect(result).toBeNull();
    expect(fetchEnvelope).not.toHaveBeenCalled();
  });

  test("returns null when there is no envelope", async () => {
    const result = await openSealedSnapshot({
      live: () => true,
      loadKey: () => "unused",
      fetchEnvelope: async () => null,
      aad: () => "aad",
      schema: anySchema,
    });
    expect(result).toBeNull();
  });

  test("returns null when the lease ends during the fetch", async () => {
    let live = true;
    const aad = vi.fn(() => "aad");
    const result = await openSealedSnapshot({
      live: () => live,
      loadKey: () => "unused",
      fetchEnvelope: async () => {
        live = false;
        return { ciphertext: "x" };
      },
      aad,
      schema: anySchema,
    });
    expect(result).toBeNull();
    // `aad` is evaluated only as the decrypt argument, so it not running proves decrypt never started.
    expect(aad).not.toHaveBeenCalled();
  });

  test("returns null and skips the fetch when the lease ends during the key load", async () => {
    const fetchEnvelope = vi.fn(async () => ({ ciphertext: "x" }));
    let live = true;
    const key = deferred<string>();
    const pending = openSealedSnapshot({
      live: () => live,
      loadKey: () => key.promise,
      fetchEnvelope,
      aad: () => "aad",
      schema: anySchema,
    });
    await Promise.resolve();
    live = false;
    key.resolve("unused");
    expect(await pending).toBeNull();
    expect(fetchEnvelope).not.toHaveBeenCalled();
  });

  test("returns null and skips parse when the lease ends during decrypt", async () => {
    const { keyBase64Url } = generateSnapshotKey();
    const ciphertext = await seal(keyBase64Url, "aad", { ok: true });
    const parse = vi.fn((value: unknown) => value);
    let decrypting = false;
    const live = vi.fn(() => !decrypting);
    const result = await openSealedSnapshot({
      live,
      loadKey: () => keyBase64Url,
      fetchEnvelope: async () => ({ ciphertext }),
      aad: () => {
        // The lease ends once decrypt has started: every later fence check fails.
        decrypting = true;
        return "aad";
      },
      schema: { parse },
    });
    expect(result).toBeNull();
    expect(live).toHaveBeenCalledTimes(4);
    expect(parse).not.toHaveBeenCalled();
  });

  test("returns the envelope with null plaintext when the key is missing", async () => {
    const envelope = { ciphertext: "x", queuedCount: 3 };
    const result = await openSealedSnapshot({
      live: () => true,
      loadKey: () => undefined,
      fetchEnvelope: async () => envelope,
      aad: () => "aad",
      schema: anySchema,
    });
    expect(result).toEqual({ envelope, plaintext: null });
  });

  test("treats a rejected key load as a missing key", async () => {
    const envelope = { ciphertext: "x" };
    const result = await openSealedSnapshot({
      live: () => true,
      loadKey: () => Promise.reject(new Error("keychain locked")),
      fetchEnvelope: async () => envelope,
      aad: () => "aad",
      schema: anySchema,
    });
    expect(result).toEqual({ envelope, plaintext: null });
  });

  test("returns the envelope with null plaintext when decrypt fails", async () => {
    const { keyBase64Url } = generateSnapshotKey();
    const ciphertext = await seal(keyBase64Url, "other-aad", { ok: true });
    const envelope = { ciphertext, quotaExhausted: true };
    const result = await openSealedSnapshot({
      live: () => true,
      loadKey: () => keyBase64Url,
      fetchEnvelope: async () => envelope,
      aad: () => "aad",
      schema: anySchema,
    });
    expect(result).toEqual({ envelope, plaintext: null });
  });

  test("returns the envelope with null plaintext when the payload fails the schema", async () => {
    const { keyBase64Url } = generateSnapshotKey();
    const ciphertext = await seal(keyBase64Url, "aad", { ok: "nope" });
    const envelope = { ciphertext };
    const result = await openSealedSnapshot({
      live: () => true,
      loadKey: () => keyBase64Url,
      fetchEnvelope: async () => envelope,
      aad: () => "aad",
      schema: z.object({ ok: z.boolean() }),
    });
    expect(result).toEqual({ envelope, plaintext: null });
  });

  test("opens a presence snapshot", async () => {
    const { keyBase64Url } = generateSnapshotKey();
    const payload = { bots: [{ id: botId, unread: true }] };
    const envelope = {
      snapshotSeq: 7,
      queuedCount: 2,
      quotaExhausted: false,
      ciphertext: await seal(keyBase64Url, botPresenceSnapshotAad(environmentId, 7), payload),
    };
    const result = await openSealedSnapshot({
      live: () => true,
      loadKey: async () => keyBase64Url,
      fetchEnvelope: async () => envelope,
      aad: (env) => botPresenceSnapshotAad(environmentId, env.snapshotSeq),
      schema: z.object({ bots: z.array(z.object({ id: z.string(), unread: z.boolean() })) }),
    });
    expect(result).toEqual({ envelope, plaintext: payload });
  });

  test("fetches as a holder of the loaded key", async () => {
    const fetchEnvelope = vi.fn(async () => null);
    await openSealedSnapshot({
      live: () => true,
      loadKey: () => "the-key",
      fetchEnvelope,
      aad: () => "aad",
      schema: anySchema,
    });
    expect(fetchEnvelope).toHaveBeenCalledWith("the-key");
  });

  test("opens a read snapshot", async () => {
    const { keyBase64Url } = generateSnapshotKey();
    const payload = { botId, messages: ["hello"] };
    const envelope = {
      snapshotSeq: 4,
      ciphertext: await seal(keyBase64Url, botReadSnapshotAad(environmentId, botId, 4), payload),
    };
    const result = await openSealedSnapshot({
      live: () => true,
      loadKey: () => keyBase64Url,
      fetchEnvelope: async () => envelope,
      aad: (env) => botReadSnapshotAad(environmentId, botId, env.snapshotSeq),
      schema: z.object({ botId: z.string(), messages: z.array(z.string()) }),
    });
    expect(result?.plaintext).toEqual(payload);
  });

  test("opens an archive page", async () => {
    const { keyBase64Url } = generateSnapshotKey();
    const payload = { pageId, messages: ["older"] };
    const envelope = {
      ciphertext: await seal(
        keyBase64Url,
        botArchivePageAad(environmentId, botId, pageId),
        payload,
      ),
    };
    const result = await openSealedSnapshot({
      live: () => true,
      loadKey: () => keyBase64Url,
      fetchEnvelope: async () => envelope,
      aad: () => botArchivePageAad(environmentId, botId, pageId),
      schema: z.object({ pageId: z.string(), messages: z.array(z.string()) }),
    });
    expect(result?.plaintext).toEqual(payload);
  });
});
