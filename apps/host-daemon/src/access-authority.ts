import type { DeviceProof } from "@sigo/access/contract";
import type { Access } from "@sigo/access/server";
import type { PushRegistrationForGatewayInput } from "@sigo/notifications/contract";

type SessionQueries = Pick<
  Access,
  | "hasSession"
  | "mayControlTerminals"
  | "sessionDeviceName"
  | "trustedDeviceIds"
  | "watchAccessSession"
>;

type AuthorityMethods = Pick<
  Access,
  | "issueChallenge"
  | "redeemGrant"
  | "issueTicket"
  | "redeemTicket"
  | "ticketStatus"
  | "cancelTicket"
  | "approvalStatus"
  | "changePolicy"
  | "setLocalPolicy"
  | "decideApproval"
  | "approveLocal"
  | "denyLocal"
  | "connect"
  | "authorizeSession"
  | "authorizeNotificationDevice"
  | "trustedDevices"
  | "confirmDevice"
  | "revokeDevice"
  | "ownerDevices"
  | "runOwnerDeviceCommand"
  | "confirmLocalDevice"
  | "revokeKnownLocalDevice"
  | "restoreLocalDevice"
  | "disconnect"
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
  registerPush(
    session: string,
    proof: DeviceProof,
    registration: PushRegistrationForGatewayInput,
  ): MaybeAsync<boolean>;
}

/** A proof or mutation could not be confirmed by the current Access worker. */
export class AccessUnavailable extends Error {
  constructor() {
    super("Access authority unavailable.");
  }
}
