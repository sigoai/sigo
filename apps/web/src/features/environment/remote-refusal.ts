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

export function readRemoteRefusal(value: string | undefined): RemoteAccessRefused | undefined {
  switch (value) {
    case "not_in_account":
    case "grant_rejected":
    case "device_revoked":
    case "approval_denied":
      return new RemoteAccessRefused(value);
  }
}
