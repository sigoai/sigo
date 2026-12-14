import type { DatabaseSync } from "node:sqlite";

import type {
  AccessPolicy,
  ApprovalStatus,
  ChannelGrant,
  ChannelTicket,
  DeviceLabel,
  DeviceKey,
  GrantRejection,
  OwnerDeviceCommand,
  OwnerDeviceResult,
  OwnerDevices,
  PendingApproval,
  TrustedDevice,
  TicketRejection,
  TicketStatus,
  TrustedDevices,
} from "../contract.ts";
import { grantKeyId, verifyBootstrapGrant } from "../domain/bootstrap-grant.ts";
import { identifyChannelDevice } from "../domain/device-proof.ts";
import { opensCommitment, verificationCode } from "../domain/verification-code.ts";
import type { RevocationCascade } from "../infrastructure/access-database.ts";
import { AccessStore, type GrantLink, type StoredDevice } from "../infrastructure/access-store.ts";
import { ServiceDiscovery, ServiceUnavailable } from "../infrastructure/service-discovery.ts";
import { matchDevicePrefix } from "./device-prefix.ts";

export { MIN_DEVICE_PREFIX } from "./device-prefix.ts";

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

/** A Trusted device whose key was authenticated by a channel. */
export type AccessSessionBinding = { readonly deviceId: string };
export interface ChannelGrantProof {
  readonly publicKey: Uint8Array;
  readonly challenge: string;
  readonly commitment: string;
}
export type ChannelGrantOutcome =
  | { trusted: true }
  | { pending: { receipt: string; expiresAt: number } };

/** Result of looking up an approval request locally by ID prefix. */
export type LocalApprovalMatch = { request: PendingApproval } | "not_found" | "ambiguous";

/** Result of looking up a device locally (as the owner holding the state directory) by device ID prefix. */
export type LocalDeviceMatch = { device: StoredDevice } | "not_found" | "ambiguous";

/** An active connection ended because its device trust was removed. */
export class DeviceTrustRevoked extends Error {}

export class Access {
  readonly #store: AccessStore;
  readonly #activeConnections = new Map<AbortController, string>();
  /** Watch the database file while connections are open so revocations or sign-outs from another process abort immediately (`#recheck`). */
  #unwatchStore: (() => void) | undefined;
  readonly #options: AccessOptions | undefined;
  readonly #serviceDiscovery: ServiceDiscovery;

  /** `cascades`: additional per-device rows (such as push registrations) deleted in the same transaction on device revocation; see `RevocationCascade`. */
  constructor(
    directory: string,
    options?: AccessOptions,
    cascades: readonly RevocationCascade[] = [],
  ) {
    this.#store = new AccessStore(directory, cascades);
    this.#options = options;
    this.#serviceDiscovery = options?.serviceDiscovery ?? new ServiceDiscovery();
  }

  /** Called only after the same channel proves receipt of the responder reply. */
  async redeemChannelGrant(
    redemption: ChannelGrant,
    proof: ChannelGrantProof,
    signal?: AbortSignal,
  ): Promise<ChannelGrantOutcome | GrantRejection> {
    const { id, key } = identifyChannelDevice(proof.publicKey);
    return this.#redeemGrant(
      { ...redemption, key, challenge: proof.challenge },
      id,
      proof.commitment,
      signal,
    );
  }

  async #redeemGrant(
    redemption: ChannelGrant & { key: DeviceKey; challenge: string },
    deviceId: string,
    commitment: string,
    signal?: AbortSignal,
  ): Promise<ChannelGrantOutcome | GrantRejection> {
    if (!opensCommitment(commitment, redemption.key, redemption.nonce)) return "invalid_grant";
    const linked = this.#options?.linkedAccount();
    const kid = grantKeyId(redemption.grant);
    if (!this.#options || !linked || !kid) return "invalid_grant";
    let key;
    try {
      key = await this.#serviceDiscovery.signingKey(linked.service, kid, signal);
    } catch (error) {
      if (error instanceof ServiceUnavailable) return "service_unavailable";
      throw error;
    }
    if (!key) return "invalid_grant";
    const accepted = verifyBootstrapGrant(redemption.grant, key, redemption.key, {
      issuer: linked.service,
      accountId: linked.accountId,
      environmentId: this.#options.environmentId,
      now: Math.floor(Date.now() / 1000),
    });
    if (!accepted) return "invalid_grant";
    const code = verificationCode(
      this.#options.environmentKey,
      redemption.key,
      redemption.challenge,
      redemption.nonce,
    );
    const link = { ...linked, ...(accepted.generation && { generation: accepted.generation }) };
    const admissible = await this.#checkGrantLink(link, signal);
    if (admissible === "service_unavailable") return admissible;
    if (
      !admissible ||
      signal?.aborted ||
      accepted.expiresAt <= Date.now() ||
      !this.#matchesLinkedAccount(link)
    )
      return "invalid_grant";
    const result = this.#store.redeemGrant(accepted, link, deviceId, redemption.device, code);
    if (result === "replayed") return "invalid_grant";
    if (result === "revoked") return "device_revoked";
    if (result.kind === "pending") {
      this.#options.onApprovalRequest?.(result.request);
      return { pending: { receipt: result.receipt, expiresAt: result.request.expiresAt } };
    }
    if (result.newDevice) this.#options.onNewDevice?.({ id: deviceId, label: redemption.device });
    return { trusted: true };
  }

  async #checkGrantLink(
    link: GrantLink,
    signal?: AbortSignal,
  ): Promise<boolean | "service_unavailable"> {
    if (!this.#options) return false;
    const status = await this.#options.readLinkStatus(link, signal);
    if (!status) return "service_unavailable";
    if (!status.linked) return false;
    if (status.active === undefined) return link.generation === undefined;
    return status.active && link.generation !== undefined && status.generation === link.generation;
  }

  #matchesLinkedAccount(link: LinkedAccount): boolean {
    const local = this.#options?.linkedAccount();
    return local?.service === link.service && local.accountId === link.accountId;
  }

  /** Issue an AddDeviceTicket locally on the Environment ("Add phone" QR code). */
  issueTicket(): { ticket: string; expiresAt: number } {
    return this.#store.tickets.issue();
  }

  redeemChannelTicket(
    redemption: ChannelTicket,
    publicKey: Uint8Array,
    signal?: AbortSignal,
  ): "trusted" | TicketRejection {
    if (signal?.aborted) return "invalid_ticket";
    const result = this.#store.tickets.redeem(
      redemption.ticket,
      identifyChannelDevice(publicKey).id,
      redemption.device,
    );
    if (result === "invalid") return "invalid_ticket";
    if (result === "revoked") return "device_revoked";
    this.#options?.onTicketRedeemed?.();
    return result;
  }

  ticketStatus(ticket: string): TicketStatus {
    return this.#store.tickets.status(ticket);
  }

  cancelTicket(ticket: string): void {
    this.#store.tickets.cancel(ticket);
  }

  approvalStatus(receipt: string): ApprovalStatus {
    return this.#store.approvalStatus(receipt);
  }

  policy(): AccessPolicy {
    return this.#store.policy();
  }

  changeChannelPolicy(actingDeviceId: string, policy: AccessPolicy): boolean {
    if (!this.#store.trustedDevice(actingDeviceId)) return false;
    this.setLocalPolicy(policy);
    return true;
  }

  /** Update AccessPolicy locally (`sigo devices approval`). */
  setLocalPolicy(policy: AccessPolicy): void {
    this.#store.setPolicy(policy);
  }

  /** A TrustedDevice approves after confirming matching verification codes, or denies. */
  decideChannelApproval(
    actingDeviceId: string,
    deviceId: string,
    decision: "approve" | "deny",
    signal?: AbortSignal,
  ): Promise<"decided" | "invalid_proof" | "unknown_request" | "service_unavailable"> {
    return this.#decideApproval(
      () => !signal?.aborted && !!this.#store.trustedDevice(actingDeviceId),
      deviceId,
      decision,
      signal,
    );
  }

  async #decideApproval(
    active: () => boolean,
    deviceId: string,
    decision: "approve" | "deny",
    signal?: AbortSignal,
  ): Promise<"decided" | "invalid_proof" | "unknown_request" | "service_unavailable"> {
    if (!active()) return "invalid_proof";
    if (decision === "deny") return this.#store.deny(deviceId) ? "decided" : "unknown_request";
    const pending = this.#store.pendingApprovalLink(deviceId);
    const link = pending?.link ?? this.#options?.linkedAccount();
    if (!pending || !link || !this.#matchesLinkedAccount(link)) return "unknown_request";
    const admissible = await this.#checkGrantLink(link, signal);
    if (admissible === "service_unavailable") return admissible;
    if (!admissible || !this.#matchesLinkedAccount(link)) return "unknown_request";
    if (!active()) return "invalid_proof";
    return this.#store.approve(deviceId, pending.receiptDigest) ? "decided" : "unknown_request";
  }

  /** Unexpired pending approval requests. */
  pendingApprovals(): PendingApproval[] {
    return this.#store.pendingApprovals();
  }

  /** Look up an unexpired approval request locally by ID prefix (at least MIN_DEVICE_PREFIX characters). */
  findLocalApproval(prefix: string): LocalApprovalMatch {
    const found = matchDevicePrefix(this.#store.pendingApprovals(), prefix, (r) => r.deviceId);
    return typeof found === "string" ? found : { request: found.match };
  }

  /** Approve locally with the same transaction semantics as a TrustedDevice approval. */
  approveLocal(deviceId: string, expected?: Pick<PendingApproval, "code" | "expiresAt">): boolean {
    if (!expected) return this.#store.approve(deviceId);
    const pending = this.#store.pendingApprovalLink(deviceId);
    if (pending?.code !== expected.code || pending.expiresAt !== expected.expiresAt) return false;
    return this.#store.approve(deviceId, pending.receiptDigest);
  }

  /** Deny locally: marks the request denied and records the device in the revocation table. */
  denyLocal(deviceId: string): boolean {
    return this.#store.deny(deviceId);
  }

  channelDeviceTrust(deviceId: string): "trusted" | "untrusted" | "reject" {
    if (this.#store.isDeviceRevoked(deviceId)) return "reject";
    return this.#store.trustedDevice(deviceId) ? "trusted" : "untrusted";
  }

  channelDeviceName(deviceId: string): string | null | undefined {
    return this.#store.trustedDevice(deviceId)?.name;
  }

  channelDeviceEnrollment(deviceId: string): number | null | undefined {
    return this.#store.deviceEnrollment(deviceId);
  }

  recordChannelActivity(deviceId: string, enrollment: number | null): void {
    this.#store.touchDevice(deviceId, enrollment);
  }

  registerChannelNotificationDevice(
    device: string,
    write: (database: DatabaseSync, device: string) => void,
  ): boolean {
    return this.#store.writeNotificationRegistration((database) => {
      if (!this.#store.trustedDevice(device)) return false;
      write(database, device);
      return true;
    });
  }

  pruneNotificationRegistrations(
    prune: (database: DatabaseSync, trusted: Set<string>) => void,
  ): void {
    this.#store.writeNotificationRegistration((database) =>
      prune(database, new Set(this.#store.trustedDeviceIds())),
    );
  }

  trustedDeviceIds(): string[] {
    return this.#store.trustedDeviceIds();
  }

  channelTrustedDevices(currentDeviceId: string): TrustedDevices | undefined {
    if (!this.#store.trustedDevice(currentDeviceId)) return undefined;
    return {
      currentDeviceId,
      devices: this.listDevices(),
      policy: this.#store.policy(),
      approvals: this.#store.pendingApprovals(),
    };
  }

  /** A TrustedDevice selects "This was me" for "New device connected". */
  confirmChannelDevice(
    actingDeviceId: string,
    deviceId: string,
  ): "confirmed" | "invalid_proof" | "unknown_device" {
    if (!this.#store.trustedDevice(actingDeviceId)) return "invalid_proof";
    return this.#store.confirmDevice(deviceId) ? "confirmed" : "unknown_device";
  }

  revokeChannelDevice(
    currentDeviceId: string,
    deviceId: string,
  ): "revoked" | "invalid_proof" | "current_device" {
    if (!this.#store.trustedDevice(currentDeviceId)) return "invalid_proof";
    if (currentDeviceId === deviceId) return "current_device";
    this.#revoke(deviceId);
    return "revoked";
  }

  /** Devices allowed to access this Computer. `online` reflects only open connections in this process (always false in CLI processes). */
  listDevices(): TrustedDevice[] {
    const online = new Set(this.#activeConnections.values());
    return this.#store
      .devices()
      .map((device) => Object.assign(device, { online: online.has(device.id) }));
  }

  ownerDevices(): OwnerDevices {
    return {
      policy: this.policy(),
      approvals: this.pendingApprovals(),
      devices: this.listDevices(),
      revoked: this.revokedDevices(),
    };
  }

  runOwnerDeviceCommand(command: OwnerDeviceCommand): OwnerDeviceResult {
    switch (command.action) {
      case "list":
        return { kind: "devices", state: this.ownerDevices() };
      case "policy":
        this.setLocalPolicy(command.policy);
        return { kind: "applied", policy: command.policy };
      case "approve":
        return this.#ownerDeviceResult(this.approveLocal(command.deviceId, command.approval));
      case "confirm":
        return this.#ownerDeviceResult(this.confirmLocalDevice(command.deviceId));
      case "deny":
        return this.#ownerDeviceResult(this.denyLocal(command.deviceId));
      case "restore":
        return this.#ownerDeviceResult(this.restoreLocalDevice(command.deviceId));
      case "revoke":
        return this.#ownerDeviceResult(this.revokeKnownLocalDevice(command.deviceId));
    }
  }

  #ownerDeviceResult(applied: boolean): OwnerDeviceResult {
    return applied ? { kind: "applied", policy: this.policy() } : { kind: "missing" };
  }

  /** Local owner actions target an existing device. */
  revokeKnownLocalDevice(deviceId: string): boolean {
    return this.trustedDeviceIds().includes(deviceId) && this.revokeLocalDevice(deviceId);
  }

  /** Look up a device locally (`sigo devices`) by ID prefix (at least MIN_DEVICE_PREFIX characters). */
  findLocalDevice(prefix: string): LocalDeviceMatch {
    const found = matchDevicePrefix(this.#store.devices(), prefix, (device) => device.id);
    return typeof found === "string" ? found : { device: found.match };
  }

  /** Confirm locally ("This was me"). */
  confirmLocalDevice(deviceId: string): boolean {
    return this.#store.confirmDevice(deviceId);
  }

  /**
   * Revoke locally: deletes sessions, the device, and push registrations in one transaction. Open
   * streams in another process (daemon) disconnect on the next session check.
   */
  revokeLocalDevice(deviceId: string): boolean {
    return this.#revoke(deviceId);
  }

  /** Devices revoked or denied locally (Account-issued grants cannot re-connect them). */
  revokedDevices(): { id: string; revokedAt: number }[] {
    return this.#store.revokedDevices();
  }

  /** Look up a revoked device locally by ID prefix (at least MIN_DEVICE_PREFIX characters). */
  findRevokedDevice(prefix: string): { id: string } | "not_found" | "ambiguous" {
    const found = matchDevicePrefix(this.#store.revokedDevices(), prefix, (device) => device.id);
    return typeof found === "string" ? found : { id: found.match.id };
  }

  /** Un-revoke locally: the device can join again via Account later, still subject to AccessPolicy. */
  restoreLocalDevice(deviceId: string): boolean {
    return this.#store.restoreDevice(deviceId);
  }

  /** Stop the authenticated channel when its trusted device is revoked. */
  watchAccessSession({ deviceId }: AccessSessionBinding, connection: AbortController): () => void {
    if (!this.#store.trustedDevice(deviceId)) {
      connection.abort();
      return () => undefined;
    }
    this.#activeConnections.set(connection, deviceId);
    this.#unwatchStore ??= this.#store.watchChanges(() => this.#recheck());
    return () => {
      this.#activeConnections.delete(connection);
      if (this.#activeConnections.size) return;
      this.#unwatchStore?.();
      this.#unwatchStore = undefined;
    };
  }

  #recheck() {
    for (const [connection, deviceId] of this.#activeConnections) {
      if (this.#store.trustedDevice(deviceId)) continue;
      connection.abort(
        this.#store.isDeviceRevoked(deviceId) ? new DeviceTrustRevoked() : undefined,
      );
    }
  }

  clearApprovalReceipt(receipt: string): void {
    this.#store.clearApprovalReceipt(receipt);
  }

  close(): void {
    this.#unwatchStore?.();
    this.#unwatchStore = undefined;
    this.#store.close();
  }

  #revoke(deviceId: string): boolean {
    const removed = this.#store.revokeDevice(deviceId);
    for (const [connection, active] of this.#activeConnections) {
      if (active === deviceId) connection.abort(new DeviceTrustRevoked());
    }
    if (removed) this.#options?.onDeviceRevoked?.(deviceId);
    return removed;
  }
}
