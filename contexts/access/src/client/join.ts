import type { DeviceKey } from "../contract.ts";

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

/** Request that Mobile and the Relay bench still name by path: does not throw on status code; caller inspects the reply. */
export type EnvironmentPost = (
  path: string,
  body: object,
  signal: AbortSignal,
) => Promise<EnvironmentReply>;

/** This device's signing key: public key presented as JWK, signature via P-256 ECDSA (SHA-256, P1363). */
export interface DeviceSigner {
  key: DeviceKey;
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
 * Computer requires a new-device approval. The channel retains access to its own approval state
 * while the caller presents the verification code.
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
export type GrantIssuer = (key: DeviceKey, signal: AbortSignal) => Promise<string>;

/** Account Service refused to sign or Account session expired: both map to "Computer not in Account". */
export type GrantRefusalCheck = (error: unknown) => boolean;
