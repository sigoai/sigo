import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { encodeEnvironmentKey } from "@sigo/relay-tunnel";
import {
  accountEnvironmentChannelKeyPath,
  CHANNEL_KEY_CERTIFICATE_LIFETIME_MS,
  CHANNEL_KEY_PROTOCOL_VERSION,
  channelKeyCertificateMessage,
  channelKeyCertificateSchema,
  type ChannelKeyCertificate,
} from "@sigo/relay/contract";
import { z } from "zod";

const ROTATE_BEFORE_MS = 86_400_000;
const PUBLISH_INTERVAL_MS = 60 * 60_000;
const RETRY_INTERVAL_MS = 60_000;
const algorithm = { name: "ECDH", namedCurve: "P-256" };

interface ChannelKeyOptions {
  directory: string;
  environmentId: string;
  identity: { publicKey: string; signingKey: CryptoKey };
}

export interface EnvironmentChannelKey {
  certificate: ChannelKeyCertificate;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

const storedKeySchema = z.object({
  notAfter: z.number().int(),
  secret: z.instanceof(Uint8Array),
  certificate: z.string(),
});

async function restoreKey(row: z.infer<typeof storedKeySchema>): Promise<EnvironmentChannelKey> {
  const certificate = channelKeyCertificateSchema.parse(JSON.parse(row.certificate));
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.importKey(
      "raw",
      Buffer.from(certificate.publicKey, "base64url"),
      algorithm,
      true,
      [],
    ),
    crypto.subtle.importKey("pkcs8", Uint8Array.from(row.secret), algorithm, false, ["deriveBits"]),
  ]);
  return { certificate, publicKey, privateKey };
}

async function generateKey(options: ChannelKeyOptions, now: number) {
  const pair = await crypto.subtle.generateKey(algorithm, true, ["deriveBits"]);
  const [secret, publicPoint] = await Promise.all([
    crypto.subtle.exportKey("pkcs8", pair.privateKey),
    crypto.subtle.exportKey("raw", pair.publicKey),
  ]);
  const payload = {
    environmentId: options.environmentId,
    protocolVersion: CHANNEL_KEY_PROTOCOL_VERSION,
    publicKey: encodeEnvironmentKey(publicPoint),
    notAfter: now + CHANNEL_KEY_CERTIFICATE_LIFETIME_MS,
  };
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    options.identity.signingKey,
    new TextEncoder().encode(channelKeyCertificateMessage(payload)),
  );
  return {
    secret: new Uint8Array(secret),
    certificate: { ...payload, signature: encodeEnvironmentKey(signature) },
  };
}

/** Shared between Host daemon and account link registration, including processes in an upgrade handoff. */
export async function readEnvironmentChannelKeys(
  options: ChannelKeyOptions,
  now: number = Date.now(),
): Promise<{ current: EnvironmentChannelKey; previous?: EnvironmentChannelKey }> {
  const { directory, identity } = options;
  const database = new DatabaseSync(join(directory, "environment.sqlite"), { timeout: 5000 });
  const pin = identity.publicKey;
  const rotateAt = now + ROTATE_BEFORE_MS;
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS relay_channel_keys (
        identity_pin TEXT NOT NULL,
        not_after INTEGER NOT NULL,
        secret BLOB NOT NULL,
        certificate TEXT NOT NULL,
        PRIMARY KEY (identity_pin, not_after)
      )
    `);
    const select = database.prepare(`
      SELECT not_after AS notAfter, secret, certificate FROM relay_channel_keys
      WHERE identity_pin = ? AND not_after > ? ORDER BY not_after DESC LIMIT 2
    `);
    const rows = () => z.array(storedKeySchema).parse(select.all(pin, now));
    database.prepare("DELETE FROM relay_channel_keys WHERE not_after <= ?").run(now);
    const existing = rows();
    if ((existing[0]?.notAfter ?? 0) <= rotateAt) {
      const { secret, certificate } = await generateKey(options, now);
      // Another caller can finish generating a replacement while this one awaits WebCrypto.
      database
        .prepare(`
        INSERT INTO relay_channel_keys (identity_pin, not_after, secret, certificate)
        SELECT ?, ?, ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM relay_channel_keys WHERE identity_pin = ? AND not_after > ?
        )
      `)
        .run(pin, certificate.notAfter, secret, JSON.stringify(certificate), pin, rotateAt);
    }
    const [current, previous] = rows();
    if (!current) throw new Error("Missing Environment channel key.");
    return {
      current: await restoreKey(current),
      ...(previous && { previous: await restoreKey(previous) }),
    };
  } finally {
    database.close();
  }
}

/** Refresh independently of Relay connectivity so an already-linked Environment can republish after downtime. */
export async function publishEnvironmentChannelKeys(
  options: ChannelKeyOptions & { service: URL },
  signal: AbortSignal,
): Promise<void> {
  const endpoint = new URL(
    accountEnvironmentChannelKeyPath(options.environmentId),
    options.service,
  );
  while (!signal.aborted) {
    let interval = RETRY_INTERVAL_MS;
    try {
      const { current } = await readEnvironmentChannelKeys(options);
      const response = await fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(current.certificate),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      await response.body?.cancel();
      if (response.ok) interval = PUBLISH_INTERVAL_MS;
    } catch {
      // Retry storage and Service failures while the current key remains present.
    }
    await delay(interval, undefined, { signal }).catch(() => undefined);
  }
}
