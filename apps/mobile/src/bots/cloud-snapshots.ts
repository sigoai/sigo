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
  createCloudEnvironment,
  fetchBotPresenceSnapshot,
  fetchBotReadArchivePage,
  fetchBotReadSnapshot,
  fetchCloudUsage,
  type CloudClientOptions,
} from "@sigo/cloud-environments/client";
import {
  botArchivePageAad,
  botPresenceSnapshotAad,
  botReadSnapshotAad,
  decryptE2eJson,
  type CloudEnvironmentStatus,
  type CloudUsageSummary,
} from "@sigo/cloud-environments/contract";
import { getRandomBytes } from "expo-crypto";
import { getItemAsync, setItemAsync } from "expo-secure-store";

import { readBearer } from "../account/account-client.ts";

// Per-environment E2E snapshot key stored in SecureStore (`sigo.snapshot-key.<environmentId>`).
// Allows mobile to decrypt `BotPresenceSnapshot`, `EncryptedBotReadSnapshot`, and R2 cold-archive pages with ZERO container wakes.
const SNAPSHOT_KEY_PREFIX = "sigo.snapshot-key.";

export function mobileSnapshotStorageKey(environmentId: string): string {
  return `${SNAPSHOT_KEY_PREFIX}${environmentId}`;
}

export async function cacheMobileSnapshotKey(
  environmentId: string,
  keyBase64Url: string,
): Promise<void> {
  try {
    await setItemAsync(mobileSnapshotStorageKey(environmentId), keyBase64Url);
  } catch {
    // Non-fatal if SecureStore is unavailable in tests or background lock.
  }
}

export async function readMobileSnapshotKey(environmentId: string): Promise<string | undefined> {
  try {
    return (await getItemAsync(mobileSnapshotStorageKey(environmentId))) ?? undefined;
  } catch {
    return undefined;
  }
}

export async function syncMobileSnapshotKey(
  environmentId: string,
  transport: BotApiTransport,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    const res = await getBotSnapshotKey(transport, signal);
    await cacheMobileSnapshotKey(environmentId, res.keyBase64Url);
    return res.keyBase64Url;
  } catch {
    return readMobileSnapshotKey(environmentId);
  }
}

async function mobileCloudOptions(service: URL): Promise<CloudClientOptions | undefined> {
  const bearerToken = await readBearer(service);
  if (!bearerToken) return undefined;
  return {
    serviceOrigin: service.origin,
    bearerToken,
  };
}

/** Fetch the signed-in account's monthly cloud quota & Cloud environment list. */
export async function fetchMobileCloudUsage(service: URL): Promise<CloudUsageSummary | undefined> {
  const options = await mobileCloudOptions(service);
  if (!options) return undefined;
  try {
    return await fetchCloudUsage(options);
  } catch {
    return undefined;
  }
}

/** Auto-provision a Cloud environment on first use from mobile (`POST /v1/cloud/environments`). */
export async function provisionMobileCloudEnvironment(
  service: URL,
  name = "Cloud environment",
): Promise<CloudEnvironmentStatus> {
  const options = await mobileCloudOptions(service);
  if (!options) throw new Error("Sign in to provision a cloud environment.");
  const bytes = getRandomBytes(12);
  const environmentId = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return createCloudEnvironment(options, { environmentId, name });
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
  const options = await mobileCloudOptions(service);
  if (!options) return null;
  try {
    const envelope = await fetchBotPresenceSnapshot(options, environmentId);
    if (!envelope) return null;
    const keyBase64Url = await readMobileSnapshotKey(environmentId);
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
  const options = await mobileCloudOptions(service);
  if (!options) return null;
  const envelope = await fetchBotReadSnapshot(options, environmentId, botId);
  if (!envelope) return null;
  const keyBase64Url = await readMobileSnapshotKey(environmentId);
  if (!keyBase64Url) return null;
  const decrypted = await decryptE2eJson({
    keyBase64Url,
    aad: botReadSnapshotAad(environmentId, botId, envelope.snapshotSeq),
    ciphertext: envelope.ciphertext,
  });
  return botReadSnapshotPlaintextSchema.parse(decrypted);
}

/** Fetch and decrypt a generational R2 cold-archive page with ZERO container wakes. */
export async function fetchMobileDecryptedArchivePage(
  service: URL,
  environmentId: string,
  botId: string,
  pageId: string,
): Promise<BotReadArchivePagePlaintext | null> {
  const options = await mobileCloudOptions(service);
  if (!options) return null;
  const envelope = await fetchBotReadArchivePage(options, environmentId, botId, pageId);
  if (!envelope) return null;
  const keyBase64Url = await readMobileSnapshotKey(environmentId);
  if (!keyBase64Url) return null;
  const decrypted = await decryptE2eJson({
    keyBase64Url,
    aad: botArchivePageAad(environmentId, botId, pageId),
    ciphertext: envelope.ciphertext,
  });
  return botReadArchivePagePlaintextSchema.parse(decrypted);
}
