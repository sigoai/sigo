import {
  challengeResponseSchema,
  grantPendingSchema,
  proofMessage,
  type DeviceLabel,
  type DeviceProof,
  type ProofPurpose,
} from "../contract.ts";
import { commitGrant, deviceVerificationCode, type Sha256 } from "./grant.ts";

// Device-side Environment connection (ADR-0002, React-free): TrustedDevices connect via /api/connect
// using their own key; on rejection, request a one-time BootstrapGrant from the Account Service and
// redeem it inside the E2EE tunnel alongside a `grant`-purpose proof-of-possession. Shared by mobile
// and desktop main process; platform differences (transport, key storage, hashing, Account Service)
// are injected by the caller.

/** Environment replied with non-2xx; `code` is the stable error code in the response body (undefined if absent). */
export class EnvironmentError extends Error {
  override name = "EnvironmentError";
  readonly status: number;
  readonly code: string | undefined;
  readonly body: unknown;

  constructor(status: number, code?: string, body?: unknown) {
    super(`Environment returned HTTP ${status}`);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface EnvironmentReply {
  status: number;
  /** Read response body chunk by chunk; releases the connection when finished or terminated early. */
  chunks(): AsyncGenerator<Uint8Array, void, undefined>;
  /** Release the connection without reading the body. */
  discard(): Promise<void>;
}

/** Environment `POST /api/*`: does not throw on status code; caller inspects the reply. */
export type EnvironmentPost = (
  path: string,
  body: object,
  signal: AbortSignal,
) => Promise<EnvironmentReply>;

/** This device's signing key: public key presented as JWK, signature via P-256 ECDSA (SHA-256, P1363). */
export interface DeviceSigner {
  key: DeviceProof["key"];
  sign(message: Uint8Array): Promise<Uint8Array>;
}

/** Read the full response body and parse as JSON (for small responses only; Terminal streams use chunks). */
export async function readJson(reply: EnvironmentReply): Promise<unknown> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of reply.chunks()) {
    parts.push(chunk);
    length += chunk.byteLength;
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  return text ? (JSON.parse(text) as unknown) : undefined;
}

/** Read error code and throw EnvironmentError on non-2xx; return 2xx as-is. */
export async function expectOk(reply: EnvironmentReply): Promise<EnvironmentReply> {
  if (reply.status >= 200 && reply.status < 300) return reply;
  let code: string | undefined;
  let body: unknown;
  try {
    body = await readJson(reply);
    if (typeof body === "object" && body && "error" in body && typeof body.error === "string")
      code = body.error;
  } catch {
    // Error body is not JSON: handle by status code alone.
  }
  throw new EnvironmentError(reply.status, code, body);
}

export type AccessRefusal =
  /** Computer is not in the Account, or the Account Service refuses to sign for it. */
  | "not_in_account"
  /** Environment rejected the grant (expired, used, or not bound to this Computer or device). */
  | "grant_rejected"
  /** This device was revoked on the Computer; Account-issued grants cannot restore it. */
  | "device_revoked";

export class AccessRefused extends Error {
  override name = "AccessRefused";
  readonly reason: AccessRefusal;
  constructor(reason: AccessRefusal) {
    super(`Environment access refused: ${reason}.`);
    this.reason = reason;
  }
}

/** Pending approval: device-computed verification code and request expiry (ms). */
export interface WaitingApproval {
  code: string;
  expiresAt: number;
}

/**
 * Computer has "New devices require approval" enabled: the grant was redeemed into a
 * PendingApproval and the connection retains a token usable once approved. Caller should display the
 * verification code and poll `/api/approval` without re-joining (which would replace this request and code).
 */
export class ApprovalPending extends Error {
  override name = "ApprovalPending";
  readonly waiting: WaitingApproval;
  constructor(waiting: WaitingApproval) {
    super("Environment requires approval.");
    this.waiting = waiting;
  }
}

/** Request a one-time BootstrapGrant for this device's public key. */
export type GrantIssuer = (key: DeviceProof["key"], signal: AbortSignal) => Promise<string>;

/** Account Service refused to sign or Account session expired: both map to "Computer not in Account". */
export type GrantRefusalCheck = (error: unknown) => boolean;

export interface JoinOptions {
  sha256: Sha256;
  issueGrant: GrantIssuer;
  /** Whether an error during grant request means the Account refuses to sign (including expired session). */
  refusesGrant: GrantRefusalCheck;
  /** Self-reported name and kind presented during grant redemption, used only to identify the device on the Computer. */
  label?: DeviceLabel | undefined;
  /** Environment public key used for the verification code when joining via Relay; when absent, approvals are treated as grant_rejected. */
  pin?: ((signal: AbortSignal) => Promise<string>) | undefined;
}

function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Fetch a challenge for a purpose and sign it to produce a proof-of-possession. `grant` purpose requires a device commitment (see `commitGrant`). */
export async function proveDevice(
  post: EnvironmentPost,
  device: DeviceSigner,
  purpose: ProofPurpose,
  signal: AbortSignal,
  commitment?: string,
): Promise<DeviceProof> {
  const reply = await expectOk(
    await post("/api/challenge", { purpose, ...(commitment && { commitment }) }, signal),
  );
  const { challenge } = challengeResponseSchema.parse(await readJson(reply));
  const signature = await device.sign(new TextEncoder().encode(proofMessage(purpose, challenge)));
  return { challenge, key: device.key, signature: base64url(signature) };
}

/**
 * Join an Environment: TrustedDevices connect with their own key; on rejection, request a grant from
 * the Account Service and redeem it inside the E2EE tunnel, making this device trusted for direct
 * connection next time. Throws ApprovalPending when approval is needed, or AccessRefused when rejected.
 */
export async function joinEnvironment(
  post: EnvironmentPost,
  device: DeviceSigner,
  signal: AbortSignal,
  options: JoinOptions,
): Promise<void> {
  const connection = await proveDevice(post, device, "connect", signal);
  const connected = await post("/api/connect", connection, signal);
  if (connected.status !== 401) {
    await (await expectOk(connected)).discard();
    return;
  }
  await connected.discard();

  // Tunnel pin is already locked to the Account-provided Environment public key; only now generate the nonce, submit the commitment, and fetch the grant challenge.
  const handshake = await commitGrant(device.key, options.sha256);
  const proof = await proveDevice(post, device, "grant", signal, handshake.commitment);
  let grant: string;
  try {
    grant = await options.issueGrant(device.key, signal);
  } catch (error) {
    // Expired session (signed out or timed out) is handled the same as Computer missing from Account: return to "My computers" to sign in or check.
    if (options.refusesGrant(error)) throw new AccessRefused("not_in_account");
    throw error;
  }
  let redeemed: EnvironmentReply;
  try {
    redeemed = await expectOk(
      await post(
        "/api/grant",
        {
          ...proof,
          grant,
          nonce: handshake.nonce,
          ...(options.label && { device: options.label }),
        },
        signal,
      ),
    );
  } catch (error) {
    if (error instanceof EnvironmentError && error.status === 403)
      throw new AccessRefused(
        error.code === "device_revoked" ? "device_revoked" : "grant_rejected",
      );
    throw error;
  }
  if (redeemed.status !== 202) {
    await redeemed.discard();
    return;
  }
  const { pending } = grantPendingSchema.parse(await readJson(redeemed));
  // Cannot compute a trustworthy code without a pin: never show a code from the Environment; treat as grant_rejected.
  if (!options.pin) throw new AccessRefused("grant_rejected");
  const code = await deviceVerificationCode(
    await options.pin(signal),
    proof,
    handshake.nonce,
    options.sha256,
  );
  throw new ApprovalPending({ code, expiresAt: pending.expiresAt });
}
