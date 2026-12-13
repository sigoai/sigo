import type { DatabaseSync } from "node:sqlite";

import type {
  AccessPolicy,
  ApprovalStatus,
  ChannelGrant,
  ChannelTicket,
  DeviceLabel,
  DeviceProof,
  GrantRedemption,
  GrantRejection,
  OwnerDeviceCommand,
  OwnerDeviceResult,
  OwnerDevices,
  PendingApproval,
  ProofPurpose,
  TrustedDevice,
  TicketRedemption,
  TicketRejection,
  TicketStatus,
  TrustedDevices,
} from "../contract.ts";
import { grantKeyId, verifyBootstrapGrant } from "../domain/bootstrap-grant.ts";
import { identifyChannelDevice, identifyDevice } from "../domain/device-proof.ts";
import { opensCommitment, verificationCode } from "../domain/verification-code.ts";
import type { RevocationCascade } from "../infrastructure/access-database.ts";
import { AccessStore, type GrantLink, type StoredDevice } from "../infrastructure/access-store.ts";
import { ServiceDiscovery, ServiceUnavailable } from "../infrastructure/service-discovery.ts";
import { Challenges } from "./challenges.ts";
import { matchDevicePrefix } from "./device-prefix.ts";

export { MIN_DEVICE_PREFIX } from "./device-prefix.ts";

type SessionPurpose = Exclude<ProofPurpose, "grant" | "connect" | "ticket">;
type DeviceAdminPurpose = Extract<
  ProofPurpose,
  "devices" | "confirm" | "revoke" | "policy" | "approve" | "deny"
>;

export function isSessionPurpose(purpose: ProofPurpose): purpose is SessionPurpose {
  return purpose !== "grant" && purpose !== "connect" && purpose !== "ticket";
}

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

/** Legacy cookie or a Trusted device whose key was authenticated by a channel. */
export type AccessSessionBinding = string | { readonly deviceId: string };
export interface ChannelGrantProof {
  readonly publicKey: Uint8Array;
  readonly challenge: string;
  readonly commitment: string;
}
export type ChannelGrantOutcome = { trusted: true } | Extract<GrantOutcome, { pending: unknown }>;

/** Result of looking up an approval request locally by ID prefix. */
export type LocalApprovalMatch = { request: PendingApproval } | "not_found" | "ambiguous";

/** Result of looking up a device locally (as the owner holding the state directory) by device ID prefix. */
export type LocalDeviceMatch = { device: StoredDevice } | "not_found" | "ambiguous";

/** An active connection ended because its device trust was removed. */
export class DeviceTrustRevoked extends Error {}

export class Access {
  readonly #store: AccessStore;
  readonly #challenges = new Challenges(isSessionPurpose);
  readonly #activeConnections = new Map<
    AbortController,
    { session: AccessSessionBinding; deviceId: string }
  >();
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

  /** Issue a challenge. The `grant` purpose requires a device commitment (validated at the boundary by `challengeRequestSchema`). */
  issueChallenge(purpose: ProofPurpose, session?: string, commitment?: string): string | undefined {
    if ((purpose === "grant") !== (commitment !== undefined)) return undefined;
    if (isSessionPurpose(purpose) && (!session || !this.hasSession(session))) return undefined;
    return this.#challenges.issue(purpose, session, commitment);
  }

  /**
   * Redeem a Service-signed BootstrapGrant: consume a `grant`-purpose challenge, verify the signature
   * against the linked Service's JWKS, validate typ, iss, sub, aud, cnf, and expiry, then in one
   * transaction record the jti and either trust the device and create an AccessSession or create a
   * PendingApproval according to AccessPolicy (deriving the verification code from the Environment
   * public key, device public key, this grant challenge, and the commitment nonce revealed by the
   * device). Rejects if the device key or nonce does not match the commitment submitted when
   * requesting the challenge, stopping a MITM from swapping values after seeing the challenge to
   * match codes.
   */
  async redeemGrant(
    redemption: GrantRedemption,
    signal?: AbortSignal,
  ): Promise<GrantOutcome | GrantRejection> {
    const challenge = this.#challenges.consume("grant", redemption.challenge);
    const deviceId = challenge && identifyDevice("grant", redemption);
    if (!deviceId || !challenge?.commitment) return "invalid_grant";
    const result = await this.#redeemGrant(
      redemption,
      deviceId,
      challenge.commitment,
      true,
      signal,
    );
    if (typeof result !== "string" && "trusted" in result)
      throw new Error("Legacy grant redemption requires an access session.");
    return result;
  }

  /** Called only after the same channel proves receipt of the responder reply. */
  async redeemChannelGrant(
    redemption: ChannelGrant,
    proof: ChannelGrantProof,
    signal?: AbortSignal,
  ): Promise<ChannelGrantOutcome | GrantRejection> {
    const { id, key } = identifyChannelDevice(proof.publicKey);
    const result = await this.#redeemGrant(
      { ...redemption, key, challenge: proof.challenge },
      id,
      proof.commitment,
      false,
      signal,
    );
    if (typeof result !== "string" && "session" in result)
      throw new Error("Channel grant redemption created a legacy lease.");
    return result;
  }

  async #redeemGrant(
    redemption: ChannelGrant & Pick<DeviceProof, "key" | "challenge">,
    deviceId: string,
    commitment: string,
    legacyLease: boolean,
    signal?: AbortSignal,
  ): Promise<GrantOutcome | ChannelGrantOutcome | GrantRejection> {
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
    const result = this.#store.redeemGrant(
      accepted,
      link,
      deviceId,
      redemption.device,
      code,
      legacyLease,
    );
    if (result === "replayed") return "invalid_grant";
    if (result === "revoked") return "device_revoked";
    if (result.kind === "pending") {
      this.#options.onApprovalRequest?.(result.request);
      return { pending: { session: result.session, expiresAt: result.request.expiresAt } };
    }
    if (result.newDevice) this.#options.onNewDevice?.({ id: deviceId, label: redemption.device });
    return result.session ? { session: result.session } : { trusted: true };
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

  /**
   * Redeem an AddDeviceTicket: consume a `ticket`-purpose challenge, then in one transaction consume
   * the ticket and create the TrustedDevice and AccessSession. Because the owner is in front of the
   * Computer when scanning, redemption counts as already approved without checking AccessPolicy or
   * a verification code.
   */
  redeemTicket(redemption: TicketRedemption): { session: string } | TicketRejection {
    const deviceId = this.#verify("ticket", redemption);
    if (!deviceId) return "invalid_ticket";
    const result = this.#redeemTicket(redemption, deviceId, true);
    if (result === "trusted")
      throw new Error("Legacy ticket redemption requires an access session.");
    return result;
  }

  redeemChannelTicket(
    redemption: ChannelTicket,
    publicKey: Uint8Array,
    signal?: AbortSignal,
  ): "trusted" | TicketRejection {
    if (signal?.aborted) return "invalid_ticket";
    const result = this.#redeemTicket(redemption, identifyChannelDevice(publicKey).id, false);
    if (typeof result !== "string")
      throw new Error("Channel ticket redemption created a legacy lease.");
    return result;
  }

  #redeemTicket(
    redemption: ChannelTicket,
    deviceId: string,
    legacyLease: boolean,
  ): { session: string } | "trusted" | TicketRejection {
    const result = this.#store.tickets.redeem(
      redemption.ticket,
      deviceId,
      redemption.device,
      legacyLease,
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

  /** A device awaiting approval polls status using the token issued by `/api/grant`. */
  approvalStatus(session: string): ApprovalStatus {
    return this.#store.approvalStatus(session);
  }

  policy(): AccessPolicy {
    return this.#store.policy();
  }

  /** A TrustedDevice updates AccessPolicy; rejects without a valid session or proof (cloud-issued credentials cannot obtain a session). */
  changePolicy(session: string, proof: DeviceProof, policy: AccessPolicy): boolean {
    if (!this.#authorizeSession("policy", session, proof)) return false;
    this.#store.setPolicy(policy);
    return true;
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
  async decideApproval(
    session: string,
    proof: DeviceProof,
    deviceId: string,
    decision: "approve" | "deny",
  ): Promise<"decided" | "invalid_proof" | "unknown_request" | "service_unavailable"> {
    if (!this.#authorizeSession(decision, session, proof)) return "invalid_proof";
    return this.#decideApproval(() => this.hasSession(session), deviceId, decision);
  }

  decideChannelApproval(
    actingDeviceId: string,
    deviceId: string,
    decision: "approve" | "deny",
    signal?: AbortSignal,
  ): ReturnType<Access["decideApproval"]> {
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
  ): ReturnType<Access["decideApproval"]> {
    if (!active()) return "invalid_proof";
    if (decision === "deny") return this.#store.deny(deviceId) ? "decided" : "unknown_request";
    const pending = this.#store.pendingApprovalLink(deviceId);
    const link = pending?.link ?? this.#options?.linkedAccount();
    if (!pending || !link || !this.#matchesLinkedAccount(link)) return "unknown_request";
    const admissible = await this.#checkGrantLink(link, signal);
    if (admissible === "service_unavailable") return admissible;
    if (!admissible || !this.#matchesLinkedAccount(link)) return "unknown_request";
    if (!active()) return "invalid_proof";
    return this.#store.approve(deviceId, pending.sessionDigest) ? "decided" : "unknown_request";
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
    return this.#store.approve(deviceId, pending.sessionDigest);
  }

  /** Deny locally: marks the request denied and records the device in the revocation table. */
  denyLocal(deviceId: string): boolean {
    return this.#store.deny(deviceId);
  }

  connect(proof: DeviceProof): string | undefined {
    const device = this.#verify("connect", proof);
    return device && this.#store.createSession(device);
  }

  channelDeviceTrust(deviceId: string): "trusted" | "untrusted" | "reject" {
    if (this.#store.isDeviceRevoked(deviceId)) return "reject";
    return this.#store.trustedDevice(deviceId) ? "trusted" : "untrusted";
  }

  channelDeviceName(deviceId: string): string | null | undefined {
    return this.#store.trustedDevice(deviceId)?.name;
  }

  hasSession(session: string): boolean {
    return this.#store.sessionDevice(session) !== undefined;
  }

  /**
   * Whether this access session may take control of Terminals: requires a valid session from a
   * TrustedDevice. Terminal creation and Take control share this single check (ADR-0008), so
   * tightening Take control later will tighten creation alongside it.
   */
  mayControlTerminals(session: string): boolean {
    return this.hasSession(session);
  }

  /** Display name of the TrustedDevice owning the AccessSession (null if unnamed); undefined if the session is invalid. */
  sessionDeviceName(session: string): string | null | undefined {
    const deviceId = this.#store.sessionDevice(session);
    if (!deviceId) return undefined;
    return this.#store.devices().find(({ id }) => id === deviceId)?.name ?? null;
  }

  authorizeSession(
    purpose: Exclude<SessionPurpose, DeviceAdminPurpose>,
    session: string,
    proof: DeviceProof,
  ): boolean {
    return this.#authorizeSession(purpose, session, proof) !== undefined;
  }

  authorizeNotificationDevice(
    purpose: "inbox" | "cli-agent-write",
    accessSession: string,
    proof: DeviceProof,
  ): string | undefined {
    return this.#authorizeSession(purpose, accessSession, proof);
  }

  registerNotificationDevice(
    session: string,
    proof: DeviceProof,
    write: (database: DatabaseSync, device: string) => void,
  ): boolean {
    return this.#store.writeNotificationRegistration((database) => {
      const device = this.#authorizeSession("push-register", session, proof);
      if (!device) return false;
      write(database, device);
      return true;
    });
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

  trustedDevices(session: string, proof: DeviceProof): TrustedDevices | undefined {
    const currentDeviceId = this.#authorizeSession("devices", session, proof);
    return currentDeviceId ? this.channelTrustedDevices(currentDeviceId) : undefined;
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
  confirmDevice(
    session: string,
    proof: DeviceProof,
    deviceId: string,
  ): "confirmed" | "invalid_proof" | "unknown_device" {
    const actingDeviceId = this.#authorizeSession("confirm", session, proof);
    return actingDeviceId ? this.confirmChannelDevice(actingDeviceId, deviceId) : "invalid_proof";
  }

  confirmChannelDevice(
    actingDeviceId: string,
    deviceId: string,
  ): ReturnType<Access["confirmDevice"]> {
    if (!this.#store.trustedDevice(actingDeviceId)) return "invalid_proof";
    return this.#store.confirmDevice(deviceId) ? "confirmed" : "unknown_device";
  }

  revokeDevice(
    session: string,
    proof: DeviceProof,
    deviceId: string,
  ): "revoked" | "invalid_proof" | "current_device" {
    const currentDeviceId = this.#authorizeSession("revoke", session, proof);
    return currentDeviceId ? this.revokeChannelDevice(currentDeviceId, deviceId) : "invalid_proof";
  }

  revokeChannelDevice(
    currentDeviceId: string,
    deviceId: string,
  ): ReturnType<Access["revokeDevice"]> {
    if (!this.#store.trustedDevice(currentDeviceId)) return "invalid_proof";
    if (currentDeviceId === deviceId) return "current_device";
    this.#revoke(deviceId);
    return "revoked";
  }

  /** Devices allowed to access this Computer. `online` reflects only open connections in this process (always false in CLI processes). */
  listDevices(): TrustedDevice[] {
    const online = new Set([...this.#activeConnections.values()].map(({ deviceId }) => deviceId));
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

  /**
   * Watch a connection bound to a session: aborts immediately on device revocation or sign-out, and
   * on a timer at the exact moment the session expires without polling by the caller. Aborts
   * immediately if the session is already invalid.
   */
  watchAccessSession(session: AccessSessionBinding, connection: AbortController): () => void {
    const deviceId =
      typeof session === "string" ? this.#store.sessionDevice(session) : session.deviceId;
    const expiresAt =
      typeof session === "string" ? this.#store.sessionExpiresAt(session) : undefined;
    if (
      !deviceId ||
      (typeof session === "string" && expiresAt === undefined) ||
      !this.#store.trustedDevice(deviceId)
    ) {
      connection.abort();
      return () => undefined;
    }
    this.#activeConnections.set(connection, { session, deviceId });
    this.#unwatchStore ??= this.#store.watchChanges(() => this.#recheck());
    const expiry =
      expiresAt === undefined
        ? undefined
        : setTimeout(() => connection.abort(), Math.max(0, expiresAt - Date.now()));
    return () => {
      clearTimeout(expiry);
      this.#activeConnections.delete(connection);
      if (this.#activeConnections.size) return;
      this.#unwatchStore?.();
      this.#unwatchStore = undefined;
    };
  }

  /** Store changed (possibly by another process): abort any connection whose session is gone. */
  #recheck() {
    for (const [connection, active] of this.#activeConnections) {
      if (
        typeof active.session === "string"
          ? this.#store.sessionDevice(active.session) === active.deviceId
          : this.#store.trustedDevice(active.deviceId)
      )
        continue;
      connection.abort(
        this.#store.isDeviceRevoked(active.deviceId) ? new DeviceTrustRevoked() : undefined,
      );
    }
  }

  disconnect(session: string): void {
    this.#store.disconnect(session);
    for (const [connection, active] of this.#activeConnections) {
      if (active.session === session) connection.abort();
    }
  }

  close(): void {
    this.#unwatchStore?.();
    this.#unwatchStore = undefined;
    this.#store.close();
  }

  #revoke(deviceId: string): boolean {
    const removed = this.#store.revokeDevice(deviceId);
    for (const [connection, active] of this.#activeConnections) {
      if (active.deviceId === deviceId) connection.abort(new DeviceTrustRevoked());
    }
    if (removed) this.#options?.onDeviceRevoked?.(deviceId);
    return removed;
  }

  #authorizeSession(
    purpose: SessionPurpose,
    session: string,
    proof: DeviceProof,
  ): string | undefined {
    const deviceId = this.#store.sessionDevice(session);
    if (!deviceId || this.#verify(purpose, proof, session) !== deviceId) return undefined;
    this.#store.touchDevice(deviceId);
    return deviceId;
  }

  #verify(purpose: ProofPurpose, proof: DeviceProof, session?: string): string | undefined {
    return this.#challenges.consume(purpose, proof.challenge, session)
      ? identifyDevice(purpose, proof)
      : undefined;
  }
}
