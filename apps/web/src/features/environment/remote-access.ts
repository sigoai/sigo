import { commitGrant, deviceVerificationCode } from "@sigo/access/client";
import { approvalStatusSchema, grantPendingSchema } from "@sigo/access/contract";
import { HTTPError } from "ky";
import { z } from "zod";

import { AccountSessionExpired, GrantRefused } from "../account/account-api.ts";
import { clearEnvironmentFilesSnapshots } from "../files/files-snapshot-idb.ts";
import { devicePublicKey } from "./device-key.ts";
import { proveDevice } from "./device-proof.ts";
import type { EnvironmentClient } from "./environment-api.ts";
import { EnvironmentNotInAccountError, type RemoteEnvironment } from "./remote-connection.ts";

// Remote environment enrollment (ADR-0002 delegated-signing flow): a Trusted device exchanges its key directly for
// an AccessSession. A new device first asks Relay to sign a one-time BootstrapGrant for its public key, then redeems
// it together with a key-possession proof inside the end-to-end encrypted tunnel. When the Environment requires new
// device approval, redemption yields PendingApproval: this device computes a verification code and waits for approval
// on the Environment or from a Trusted device.

export type RemoteRefusal =
  /** This computer is not in the Account, or Relay refused to sign for it. */
  | "not_in_account"
  /** The Environment rejected the grant (expired, used, or not for this computer or device). */
  | "grant_rejected"
  /** This device was revoked on the computer; Account delegated signing cannot restore it. */
  | "device_revoked"
  /** The computer denied this device's request when new-device approval is required. */
  | "approval_denied";

export class RemoteAccessRefused extends Error {
  override name = "RemoteAccessRefused";
  readonly reason: RemoteRefusal;
  constructor(reason: RemoteRefusal) {
    super(`Remote access refused: ${reason}.`);
    this.reason = reason;
  }
}

async function errorCode(error: HTTPError) {
  const body: unknown = await error.response.json().catch(() => undefined);
  return typeof body === "object" && body && "error" in body ? body.error : undefined;
}

/** Waiting for approval: verification code computed by this device and request expiration time (ms). */
export const waitingApprovalSchema: z.ZodObject<{ code: z.ZodString; expiresAt: z.ZodNumber }> =
  z.object({ code: z.string(), expiresAt: z.number().int() });
export type WaitingApproval = z.infer<typeof waitingApprovalSchema>;

function approvalKey({ service, environmentId }: RemoteEnvironment) {
  return `sigo-relay-approval:${service.origin}:${environmentId}`;
}

/** Pending approval in this tab (persisted across refresh to keep showing the same code and denial state). */
export function loadWaitingApproval(remote: RemoteEnvironment): WaitingApproval | undefined {
  try {
    const parsed = waitingApprovalSchema.safeParse(
      JSON.parse(sessionStorage.getItem(approvalKey(remote)) ?? "null"),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    // If storage is unavailable or corrupted, treat as no pending request and request again.
    return undefined;
  }
}

export function clearWaitingApproval(remote: RemoteEnvironment): void {
  try {
    sessionStorage.removeItem(approvalKey(remote));
  } catch {
    // No record existed if storage is unavailable.
  }
}

function saveWaitingApproval(remote: RemoteEnvironment, waiting: WaitingApproval) {
  try {
    sessionStorage.setItem(approvalKey(remote), JSON.stringify(waiting));
  } catch {
    // If storage is unavailable, show the verification code only in the current page session.
  }
}

async function sha256(bytes: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

/** A device waiting for approval polls status using the token issued by `/api/grant`. */
export async function readApprovalStatus(client: EnvironmentClient, signal?: AbortSignal) {
  const reply = await client.api.post("/api/approval", { ...(signal && { signal }) }).json();
  return approvalStatusSchema.parse(reply);
}

/**
 * Joins a remote Environment; returns this device's verification code if approval is required, or undefined once enrolled.
 * Runs on the client's current session; callers go through `joinSession` so concurrent joins coalesce.
 */
export async function joinRemoteEnvironment(
  client: EnvironmentClient,
  key: CryptoKeyPair,
  signal?: AbortSignal,
): Promise<WaitingApproval | undefined> {
  const { target: remote, connection } = client;
  if (remote.via !== "relay" || !connection)
    throw new Error("Missing remote environment connection.");
  try {
    await client.api.post("/api/connect", {
      json: await proveDevice(client, "connect", key, signal),
      ...(signal && { signal }),
    });
    clearWaitingApproval(remote);
    return undefined;
  } catch (error) {
    if (!(error instanceof HTTPError) || error.response.status !== 401) throw error;
  }
  // The tunnel is already pinned to the Environment's public key from the Account; generate nonce, send commitment, then fetch grant challenge.
  const pin = await connection.pin();
  const handshake = await commitGrant(await devicePublicKey(key), sha256);
  const proof = await proveDevice(client, "grant", key, signal, handshake.commitment);
  let grant: string;
  try {
    grant = await connection.grant(proof.key, signal);
  } catch (error) {
    // Expired/signed-out session matches missing computer in Account: return to "My computers" to sign in again or verify.
    if (error instanceof GrantRefused || error instanceof AccountSessionExpired)
      throw new RemoteAccessRefused("not_in_account");
    throw error;
  }
  try {
    const response = await client.api.post("/api/grant", {
      json: { ...proof, grant, nonce: handshake.nonce, device: connection.label() },
      ...(signal && { signal }),
    });
    if (response.status !== 202) return undefined;
    const { pending } = grantPendingSchema.parse(await response.json());
    const code = await deviceVerificationCode(pin, proof, handshake.nonce, sha256);
    const waiting = { code, expiresAt: pending.expiresAt };
    saveWaitingApproval(remote, waiting);
    return waiting;
  } catch (error) {
    if (error instanceof HTTPError && error.response.status === 403) {
      const revoked = (await errorCode(error)) === "device_revoked";
      if (revoked) {
        void clearEnvironmentFilesSnapshots(client.target.environmentId);
      }
      throw new RemoteAccessRefused(revoked ? "device_revoked" : "grant_rejected");
    }
    throw error;
  }
}

/** Reason remote enrollment failed; returns undefined if the error is not an access refusal. */
export function remoteRefusal(error: unknown): RemoteRefusal | undefined {
  if (error instanceof RemoteAccessRefused) return error.reason;
  if (error instanceof EnvironmentNotInAccountError) return "not_in_account";
  return undefined;
}
