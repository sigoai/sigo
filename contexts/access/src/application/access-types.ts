import type { DeviceLabel, PendingApproval, ProofPurpose } from "../contract.ts";
import type { StoredDevice } from "../infrastructure/access-store.ts";
import type { ServiceDiscovery } from "../infrastructure/service-discovery.ts";

/** Service and Account currently linked by this Environment (written by `sigo login`); undefined when unlinked or unlinked later. */
export interface LinkedAccount {
  service: string;
  accountId: string;
}

/** "New device connected": a device became trusted for the first time via an Account-issued grant. */
export interface NewDevice {
  id: string;
  label: DeviceLabel | undefined;
}

export interface AccessOptions {
  environmentId: string;
  /** Discovery of the linked Service, shared with the Relay connector so one read serves both JWKS and the Relay origin. */
  serviceDiscovery?: ServiceDiscovery;
  /** Environment public key (raw P-256 base64url, the same key registered with the Relay and pinned by devices), used to derive verification codes. */
  environmentKey: string;
  /** Read on every redemption so grants are rejected immediately once the Account is unlinked. */
  linkedAccount: () => LinkedAccount | undefined;
  readLinkStatus: (
    link: LinkedAccount,
    signal?: AbortSignal,
  ) => Promise<{ linked: boolean; active?: boolean; generation?: string } | undefined>;
  /** Called after a new device joins via Account for the first time (transaction committed), so the Environment notifies locally. */
  onNewDevice?: (device: NewDevice) => void;
  /** Called after a scanning device redeems an AddDeviceTicket (transaction committed), so desktop shows "Connected". */
  onTicketRedeemed?: () => void;
  /** Called after a new device submits an approval request under "New devices require approval" (transaction committed), so the Environment displays the verification code locally. */
  onApprovalRequest?: (request: PendingApproval) => void;
  /** Called after a device is revoked (transaction committed and push registrations cascade-deleted), so push syncs the gateway registration. */
  onDeviceRevoked?: (deviceId: string) => void;
}

/** Outcome of redeeming a grant: either trusted immediately with a session, or pending approval (token is unusable until approved). */
export type GrantOutcome =
  | { session: string }
  | { pending: { session: string; expiresAt: number } };

/** Result of looking up an approval request locally by ID prefix. */
export type LocalApprovalMatch = { request: PendingApproval } | "not_found" | "ambiguous";

/** Result of looking up a device locally (as the owner holding the state directory) by device ID prefix. */
export type LocalDeviceMatch = { device: StoredDevice } | "not_found" | "ambiguous";

/** An active connection ended because its device trust was removed. */
export class DeviceTrustRevoked extends Error {}

export function isSessionPurpose(purpose: ProofPurpose): purpose is SessionPurpose {
  return purpose !== "grant" && purpose !== "connect" && purpose !== "ticket";
}

export type SessionPurpose = Exclude<ProofPurpose, "grant" | "connect" | "ticket">;
