import { getBotSnapshotKey, type BotApiTransport } from "@sigo/bots/client";
import {
  botPresenceSnapshotPlaintextSchema,
  botReadArchivePagePlaintextSchema,
  botReadSnapshotPlaintextSchema,
  type BotPresenceSnapshotPlaintext,
  type BotReadArchivePagePlaintext,
  type BotReadSnapshotPlaintext,
} from "@sigo/bots/contract";
import {
  fetchBotPresenceSnapshot,
  fetchBotReadArchivePage,
  fetchBotReadSnapshot,
  type CloudClientOptions,
} from "@sigo/cloud-environments/client";
import {
  botArchivePageAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
  decryptE2eJson,
} from "@sigo/cloud-environments/contract";

import { readBearer } from "../account/account-client.ts";
import {
  loadMobileSnapshotKey,
  mobileAccess,
  saveMobileSnapshotKey,
  type MobileAccessLease,
} from "../security/access-scopes.ts";

export async function syncMobileSnapshotKey(
  lease: MobileAccessLease,
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const active = signal ? AbortSignal.any([lease.signal, signal]) : lease.signal;
  if (active.aborted) return undefined;
  try {
    const res = await getBotSnapshotKey(transport, active);
    if (active.aborted) return undefined;
    await saveMobileSnapshotKey(lease, res.keyBase64Url);
    return active.aborted ? undefined : res.keyBase64Url;
  } catch {
    return active.aborted ? undefined : loadMobileSnapshotKey(lease).catch(() => undefined);
  }
}

export async function mobileCloudOptions(service: URL): Promise<CloudClientOptions | undefined> {
  const bearerToken = await readBearer(service);
  if (!bearerToken) return undefined;
  return {
    serviceOrigin: service.origin,
    bearerToken,
  };
}

export interface MobileDecryptedPresence {
  readonly queuedCount: number;
  readonly quotaExhausted: boolean;
  readonly plaintext: BotPresenceSnapshotPlaintext | null;
}

/** Fetch and decrypt `BotPresenceSnapshot` from Relay with ZERO container wakes. */
export async function fetchMobileDecryptedPresence(
  service: URL,
  environmentId: string,
): Promise<MobileDecryptedPresence | null> {
  const lease = mobileAccess.lease({ origin: service.origin, environmentId });
  if (lease.signal.aborted) return null;
  const options = await mobileCloudOptions(service);
  if (!options || lease.signal.aborted) return null;
  try {
    const envelope = await fetchBotPresenceSnapshot(options, environmentId);
    if (!envelope || lease.signal.aborted) return null;
    const keyBase64Url = await loadMobileSnapshotKey(lease).catch(() => undefined);
    if (lease.signal.aborted) return null;
    if (!keyBase64Url) {
      return {
        queuedCount: envelope.queuedCount,
        quotaExhausted: envelope.quotaExhausted,
        plaintext: null,
      };
    }
    const decrypted = await decryptE2eJson({
      keyBase64Url,
      aad: botPresenceSnapshotAad(environmentId, envelope.snapshotSeq),
      ciphertext: envelope.ciphertext,
    });
    if (lease.signal.aborted) return null;
    return {
      queuedCount: envelope.queuedCount,
      quotaExhausted: envelope.quotaExhausted,
      plaintext: botPresenceSnapshotPlaintextSchema.parse(decrypted),
    };
  } catch {
    return null;
  }
}

/** Fetch and decrypt `EncryptedBotReadSnapshot` from Relay/R2 with ZERO container wakes. */
export async function fetchMobileDecryptedReadSnapshot(
  service: URL,
  environmentId: string,
  botId: string,
): Promise<BotReadSnapshotPlaintext | null> {
  const lease = mobileAccess.lease({ origin: service.origin, environmentId });
  if (lease.signal.aborted) return null;
  const options = await mobileCloudOptions(service);
  if (!options || lease.signal.aborted) return null;
  const envelope = await fetchBotReadSnapshot(options, environmentId, botId);
  if (!envelope || lease.signal.aborted) return null;
  const keyBase64Url = await loadMobileSnapshotKey(lease).catch(() => undefined);
  if (!keyBase64Url) return null;
  const decrypted = await decryptE2eJson({
    keyBase64Url,
    aad: botReadSnapshotAad(environmentId, botId, envelope.snapshotSeq),
    ciphertext: envelope.ciphertext,
  });
  return lease.signal.aborted ? null : botReadSnapshotPlaintextSchema.parse(decrypted);
}

/** Fetch and decrypt a generational R2 cold-archive page with ZERO container wakes. */
export async function fetchMobileDecryptedArchivePage(
  service: URL,
  environmentId: string,
  botId: string,
  pageId: string,
): Promise<BotReadArchivePagePlaintext | null> {
  const lease = mobileAccess.lease({ origin: service.origin, environmentId });
  if (lease.signal.aborted) return null;
  const options = await mobileCloudOptions(service);
  if (!options || lease.signal.aborted) return null;
  const envelope = await fetchBotReadArchivePage(options, environmentId, botId, pageId);
  if (!envelope || lease.signal.aborted) return null;
  const keyBase64Url = await loadMobileSnapshotKey(lease).catch(() => undefined);
  if (!keyBase64Url) return null;
  const decrypted = await decryptE2eJson({
    keyBase64Url,
    aad: botArchivePageAad(environmentId, botId, pageId),
    ciphertext: envelope.ciphertext,
  });
  return lease.signal.aborted ? null : botReadArchivePagePlaintextSchema.parse(decrypted);
}
