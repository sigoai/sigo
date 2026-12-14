import type { Access } from "@sigo/access/server";
import type { PushRegistrationForGatewayInput } from "@sigo/notifications/contract";

type SessionQueries = Pick<
  Access,
  | "trustedDeviceIds"
  | "watchAccessSession"
  | "channelDeviceName"
  | "channelDeviceTrust"
  | "channelDeviceEnrollment"
>;

type AuthorityMethods = Pick<
  Access,
  | "redeemChannelGrant"
  | "redeemChannelTicket"
  | "decideChannelApproval"
  | "channelTrustedDevices"
  | "recordChannelActivity"
  | "changeChannelPolicy"
  | "confirmChannelDevice"
  | "revokeChannelDevice"
  | "issueTicket"
  | "ticketStatus"
  | "cancelTicket"
  | "approvalStatus"
  | "setLocalPolicy"
  | "approveLocal"
  | "denyLocal"
  | "ownerDevices"
  | "runOwnerDeviceCommand"
  | "confirmLocalDevice"
  | "revokeKnownLocalDevice"
  | "restoreLocalDevice"
  | "clearApprovalReceipt"
>;

export type MaybeAsync<T> = T | Promise<T>;

type AwaitableMethods<T> = {
  [Key in keyof T]: T[Key] extends (...args: infer Args) => infer Reply
    ? (...args: Args) => MaybeAsync<Awaited<Reply>>
    : never;
};

/** Data-plane session checks stay synchronous. Proof and mutation requests can cross a process boundary. */
export type AccessOperations = AwaitableMethods<AuthorityMethods>;
export type AccessAuthority = SessionQueries & AccessOperations;

export interface PushRegistrationAuthority {
  registerChannelPush(
    deviceId: string,
    registration: PushRegistrationForGatewayInput,
  ): MaybeAsync<boolean>;
}

/** A proof or mutation could not be confirmed by the current Access worker. */
export class AccessUnavailable extends Error {
  constructor() {
    super("Access authority unavailable.");
  }
}

/** The transport ended while device trust may still hold. */
export class SecureChannelInterrupted extends Error {
  constructor(cause: unknown) {
    super("Secure channel transport interrupted.", { cause });
  }
}
