import { sha256 } from "@noble/hashes/sha2.js";
import {
  joinEnvironment as joinWith,
  type DeviceSigner,
  type EnvironmentPost,
  type GrantIssuer,
} from "@sigo/access/client";
import type { DeviceLabel } from "@sigo/access/contract";
import { AccountSessionExpired, GrantRefused } from "@sigo/accounts/client";

// Join environment (ADR-0002): flow is shared with the desktop main process via @sigo/access/client; mobile only wires noble's SHA-256
// and account service grant refusal errors.

export {
  AccessRefused,
  ApprovalPending,
  proveDevice,
  type AccessRefusal,
  type GrantIssuer,
  type WaitingApproval,
} from "@sigo/access/client";

/** Environment public key used to compute the verification code when joining via Relay. */
export interface ApprovalContext {
  pin(signal: AbortSignal): Promise<string>;
}

/**
 * Join an environment: a Trusted device connects with its own key; if rejected, requests a grant from the account service
 * and redeems it inside the E2E encrypted tunnel, making this device a Trusted device for direct connection next time.
 */
export function joinEnvironment(
  post: EnvironmentPost,
  device: DeviceSigner,
  issueGrant: GrantIssuer,
  signal: AbortSignal,
  /** Self-reported name and type when redeeming a grant, used only to identify the device in the computer's device list. */
  label?: DeviceLabel,
  approval?: ApprovalContext,
): Promise<void> {
  return joinWith(post, device, signal, {
    sha256,
    issueGrant,
    refusesGrant: (error) =>
      error instanceof GrantRefused || error instanceof AccountSessionExpired,
    label,
    pin: approval && ((pinSignal) => approval.pin(pinSignal)),
  });
}
