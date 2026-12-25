import {
  fetchBotMigrationSnapshot,
  fetchBotPresenceSnapshot,
  fetchBotReadArchivePage,
  fetchBotReadSnapshot,
} from "@sigo/cloud-environments/client";
import {
  generateSnapshotKey,
  sha256Hex,
  snapshotReadToken,
} from "@sigo/cloud-environments/contract";
import { afterEach, expect, test } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { signEnvRequest } from "./cloud-environment-helpers.ts";
import { createEnvironment, link } from "./environments.ts";
import { startService, type TestService } from "./service.ts";

let service: TestService | undefined;

afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

const ciphertext = Buffer.from("sealed Bot conversation").toString("base64url");

async function start() {
  const running = await startService();
  service = running;
  const account = await createTestAccount(await running.d1());
  const env = createEnvironment();
  expect((await link(running, account, env)).status).toBe(200);
  const base = `/v1/environments/${env.id}`;
  const bot = `${base}/bots/bot_trust`;
  let snapshotSeq = 0;
  /** Uploads as a Host daemon. A daemon of an earlier version names no key holder. */
  const publish = async (keyId: string, keyBase64Url?: string) => {
    snapshotSeq += 1;
    const body = JSON.stringify({
      snapshotSeq,
      keyId,
      ciphertext,
      contentHash: await sha256Hex(ciphertext),
      updatedAt: Date.now(),
      ...(keyBase64Url && {
        readTokenHash: await sha256Hex(await snapshotReadToken(keyBase64Url, env.id)),
      }),
    });
    const statuses: number[] = [];
    for (const path of [
      `${base}/bot-presence`,
      `${bot}/read-snapshot`,
      `${bot}/read-snapshot/pages/page-one`,
      `${bot}/migration-snapshot`,
    ]) {
      const reply = await running.fetch(path, {
        method: "PUT",
        headers: { Authorization: signEnvRequest(env, "PUT", path, body) },
        body,
      });
      statuses.push(reply.status);
    }
    expect(statuses).toEqual([200, 200, 200, 200]);
  };
  const options = {
    serviceOrigin: "https://sigo.example",
    bearerToken: account.sessionToken,
    fetch: ((input: URL, init?: { readonly headers?: Record<string, string> }) =>
      running.fetch(input.pathname, init)) as typeof fetch,
  };
  /** What a device that holds `key` can read. */
  const read = async (key?: string) => ({
    presence: (await fetchBotPresenceSnapshot(options, env.id, key))?.ciphertext,
    conversation: (await fetchBotReadSnapshot(options, env.id, "bot_trust", key))?.ciphertext,
    page: (await fetchBotReadArchivePage(options, env.id, "bot_trust", "page-one", key))
      ?.ciphertext,
    migration: (await fetchBotMigrationSnapshot(options, env.id, "bot_trust", key))?.ciphertext,
  });
  return { account, base, bot, publish, read, running };
}

const everything = {
  presence: ciphertext,
  conversation: ciphertext,
  page: ciphertext,
  migration: ciphertext,
};
/** The counts of the presence snapshot stay readable, without its sealed content. */
const nothing = {
  presence: "",
  conversation: undefined,
  page: undefined,
  migration: undefined,
};

test("an account session alone does not read a snapshot", async () => {
  const { account, bot, publish, read, running } = await start();
  const { keyId, keyBase64Url } = generateSnapshotKey();
  await publish(keyId, keyBase64Url);

  const reply = await running.fetch(`${bot}/read-snapshot`, {
    headers: { Authorization: `Bearer ${account.sessionToken}` },
  });
  expect(reply.status).toBe(403);
  expect(await reply.json()).toMatchObject({ error: "device_trust_required" });
  expect(await read()).toEqual(nothing);
  expect(await read(generateSnapshotKey().keyBase64Url)).toEqual(nothing);
  expect(await read(keyBase64Url)).toEqual(everything);
});

test("a rotated key ends the access of a device that holds the earlier one", async () => {
  const { publish, read } = await start();
  const revoked = generateSnapshotKey();
  const current = generateSnapshotKey();
  await publish(revoked.keyId, revoked.keyBase64Url);
  await publish(current.keyId, current.keyBase64Url);
  expect(await read(revoked.keyBase64Url)).toEqual(nothing);
  expect(await read(current.keyBase64Url)).toEqual(everything);
});

test("a daemon of an earlier version keeps the requirement of the same key", async () => {
  const { publish, read } = await start();
  const { keyId, keyBase64Url } = generateSnapshotKey();
  await publish(keyId);
  expect(await read()).toEqual(everything);
  await publish(keyId, keyBase64Url);
  await publish(keyId);
  expect(await read()).toEqual(nothing);
  expect(await read(keyBase64Url)).toEqual(everything);
});
