export interface OwnerDevice {
  readonly id: string;
  readonly name?: string | null;
  readonly kind?: string | null;
  readonly addedWithTicket: boolean;
  readonly addedAtMs?: number | null;
  readonly lastActiveAtMs?: number | null;
  readonly online: boolean;
  readonly confirmed: boolean;
}

export interface OwnerDeviceApproval {
  readonly deviceId: string;
  readonly name?: string | null;
  readonly kind?: string | null;
  readonly code: string;
  readonly expiresAtMs: number;
}

export interface RevokedOwnerDevice {
  readonly id: string;
  readonly revokedAtMs: number;
}

export interface OwnerDevices {
  readonly askBeforeConnecting: boolean;
  readonly approvals: readonly OwnerDeviceApproval[];
  readonly devices: readonly OwnerDevice[];
  readonly revoked: readonly RevokedOwnerDevice[];
}

/** Decisions resolve to `false` when they did not happen: cancelled, or changed since shown. */
export interface SigoDevicesModule {
  list(): Promise<OwnerDevices>;
  confirm(deviceId: string): Promise<boolean>;
  revoke(deviceId: string, name: string): Promise<boolean>;
  revokeNow(deviceId: string): Promise<boolean>;
  restore(deviceId: string): Promise<boolean>;
  approve(deviceId: string, code: string, expiresAtMs: number): Promise<boolean>;
  deny(deviceId: string): Promise<boolean>;
  setAskBeforeConnecting(ask: boolean): Promise<boolean>;
}
