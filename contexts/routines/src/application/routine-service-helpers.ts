import { randomBytes } from "node:crypto";

import { generateIngressKeyPair, sha256Hex } from "@sigo/cloud-environments/contract";

import { type BotRoutinesMigrationBundle, type RoutineTrigger } from "../contract.ts";
import { computeNextScheduleAt, computeStaggerOffsetMs } from "../domain/schedule.ts";
import type { PreparedBotRoutinesImport } from "./routine-service-types.ts";

export async function generateWebhookCryptoMaterial(): Promise<{
  readonly rawToken: string;
  readonly tokenHash: string;
  readonly ingressPublicKey: string;
  readonly ingressPrivateKeyPkcs8Base64: string;
}> {
  const rawToken = `wh_${randomBytes(24).toString("base64url")}`;
  const tokenHash = await sha256Hex(rawToken);
  const keyPair = await generateIngressKeyPair();
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
  return {
    rawToken,
    tokenHash,
    ingressPublicKey: keyPair.publicKey,
    ingressPrivateKeyPkcs8Base64: Buffer.from(pkcs8).toString("base64"),
  };
}

export async function importX25519PrivateKey(pkcs8Base64: string): Promise<CryptoKey> {
  const bytes = Buffer.from(pkcs8Base64, "base64");
  return crypto.subtle.importKey("pkcs8", bytes, { name: "X25519" }, false, ["deriveBits"]);
}

export function initialNextRunAt(
  routineId: string,
  trigger: RoutineTrigger,
  enabled: boolean,
  now: number,
): number | null {
  if (!enabled) return null;
  if (trigger.kind === "schedule") {
    return computeNextScheduleAt(trigger, now);
  }
  if (trigger.kind === "condition") {
    const stagger = computeStaggerOffsetMs(routineId, trigger.pollIntervalMs);
    return now + stagger;
  }
  return null;
}

export async function prepareBotRoutinesImport(
  bundle: BotRoutinesMigrationBundle,
): Promise<PreparedBotRoutinesImport> {
  // Pre-generate destination X25519 key pairs outside the synchronous SQLite transaction.
  const generatedKeysByRoutineId = new Map<
    string,
    { readonly ingressPublicKey: string; readonly ingressPrivateKeyPkcs8Base64: string }
  >();
  for (const entry of bundle.routines) {
    if (entry.webhookRoute) {
      const keyPair = await generateIngressKeyPair();
      const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
      generatedKeysByRoutineId.set(entry.id, {
        ingressPublicKey: keyPair.publicKey,
        ingressPrivateKeyPkcs8Base64: Buffer.from(pkcs8).toString("base64"),
      });
    }
  }
  return { bundle, generatedKeysByRoutineId };
}
