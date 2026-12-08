import {
  challengeResponseSchema,
  environmentKeyFingerprint,
  proofMessage,
  type AddDeviceCode,
  type DeviceLabel,
  type DeviceProof,
} from "./contract.ts";

export {
  commitGrant,
  deviceVerificationCode,
  type GrantHandshake,
  type Sha256,
} from "./client/grant.ts";
export {
  AccessRefused,
  ApprovalPending,
  EnvironmentError,
  expectOk,
  joinEnvironment,
  proveDevice,
  readJson,
  type AccessRefusal,
  type DeviceSigner,
  type EnvironmentPost,
  type EnvironmentReply,
  type GrantIssuer,
  type GrantRefusalCheck,
  type JoinOptions,
  type WaitingApproval,
} from "./client/join.ts";
export {
  accessSessionKeeper,
  memorySessionStore,
  type AccessSessionKeeper,
  type AccessSessionKeeperOptions,
  type AccessSessionLease,
  type AccessSessionStore,
} from "./client/session-lease.ts";

// Device-side "Add device" flow (React-free, shared by mobile and Seam 2 tests):
// Redeem one-time login handoff for an Account session -> read the Environment public key from the
// Account Service and verify it against the QR code fingerprint -> only if they match, open the E2EE
// tunnel using that key and present the AddDeviceTicket with a proof-of-possession. Because the QR
// code was obtained directly in front of the Computer, this rejects if the Service swaps keys as a MITM.

export type AddDeviceRefusal =
  /** One-time login handoff credential is invalid, already used, or expired. */
  | "login_rejected"
  /** Signed-in Account does not contain the Computer from the QR code. */
  | "not_in_account"
  /** Environment public key returned by the Account Service does not match the QR code fingerprint: refuse to connect. */
  | "key_mismatch"
  /** Environment rejected the ticket (already used, expired, or cancelled). */
  | "invalid_ticket"
  /** This device was previously revoked on the Computer. */
  | "device_revoked";

export class AddDeviceRefused extends Error {
  override name = "AddDeviceRefused";
  readonly reason: AddDeviceRefusal;
  constructor(reason: AddDeviceRefusal) {
    super(`Adding this device was refused: ${reason}.`);
    this.reason = reason;
  }
}

export interface AddDeviceReply {
  status: number;
  body: unknown;
}

/** Platform capabilities: Account Service, hashing, relayed Environment requests, and this device's signing key. */
export interface AddDevicePort {
  /** Sign into the Account with a one-time login handoff credential; returns false if rejected. */
  signIn(login: string, signal: AbortSignal): Promise<boolean>;
  /** Environment public key (pin) listed by the Account Service for this Computer; returns undefined if absent from the Account. */
  environmentKey(signal: AbortSignal): Promise<string | undefined>;
  sha256(bytes: Uint8Array): Uint8Array | Promise<Uint8Array>;
  /** Send one Environment `/api/*` request over the Relay using the verified pin and read the JSON response. */
  post(pin: string, path: string, body: object, signal: AbortSignal): Promise<AddDeviceReply>;
  device: { key: DeviceProof["key"]; sign(message: Uint8Array): Promise<Uint8Array> };
  /** Self-reported name and kind presented during redemption, shown in the Computer's device list and "Connected". */
  label?: DeviceLabel;
}

function base64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function errorCode(body: unknown) {
  return typeof body === "object" && body && "error" in body ? body.error : undefined;
}

/**
 * Sign in via QR code and register this device as a TrustedDevice on the Computer. Returns the
 * verified Environment public key on success; throws AddDeviceRefused on refusal, and propagates
 * network or protocol errors as usual.
 */
export async function addDeviceWithCode(
  code: AddDeviceCode,
  port: AddDevicePort,
  signal: AbortSignal,
): Promise<{ pin: string }> {
  if (!(await port.signIn(code.login, signal))) throw new AddDeviceRefused("login_rejected");
  const pin = await port.environmentKey(signal);
  if (!pin) throw new AddDeviceRefused("not_in_account");
  if ((await environmentKeyFingerprint(pin, (bytes) => port.sha256(bytes))) !== code.fingerprint)
    throw new AddDeviceRefused("key_mismatch");

  const challenged = await port.post(pin, "/api/challenge", { purpose: "ticket" }, signal);
  if (challenged.status !== 200) throw new Error(`Environment returned HTTP ${challenged.status}.`);
  const { challenge } = challengeResponseSchema.parse(challenged.body);
  const signature = await port.device.sign(
    new TextEncoder().encode(proofMessage("ticket", challenge)),
  );
  const redeemed = await port.post(
    pin,
    "/api/ticket",
    {
      challenge,
      key: port.device.key,
      signature: base64url(signature),
      ticket: code.ticket,
      ...(port.label && { device: port.label }),
    },
    signal,
  );
  if (redeemed.status === 403)
    throw new AddDeviceRefused(
      errorCode(redeemed.body) === "device_revoked" ? "device_revoked" : "invalid_ticket",
    );
  if (redeemed.status !== 200) throw new Error(`Environment returned HTTP ${redeemed.status}.`);
  return { pin };
}
