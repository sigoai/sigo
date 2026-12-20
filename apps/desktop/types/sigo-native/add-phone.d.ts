import type { Accessor } from "../nsh/index.d.ts";

export interface PhonePairingTarget {
  readonly account: string;
  readonly service: string;
  readonly computer: string;
}

export type PhonePairingSnapshot =
  | {
      readonly phase:
        | "checking"
        | "signedOut"
        | "sessionExpired"
        | "linkRequired"
        | "accountMismatch"
        | "hostUnavailable"
        | "serviceUnavailable"
        | "updateRequired"
        | "failed";
    }
  | {
      readonly phase: "expired" | "denied" | "cancelled" | "revoked";
      readonly target: PhonePairingTarget;
    }
  | {
      readonly phase: "pending";
      readonly target: PhonePairingTarget;
      readonly deviceId: string;
      readonly deviceName: string;
      readonly code: string;
      readonly expiresAtMs: number;
    }
  | {
      readonly phase: "reconnecting";
      readonly target: PhonePairingTarget;
      readonly approvalPending: boolean;
      readonly retryAvailable: boolean;
    }
  | { readonly phase: "outcomeUnavailable"; readonly target: PhonePairingTarget }
  | { readonly phase: "ready"; readonly target: PhonePairingTarget }
  | { readonly phase: "creating"; readonly target: PhonePairingTarget }
  | {
      readonly phase: "waiting";
      readonly target: PhonePairingTarget;
      readonly modules: readonly string[];
      readonly expiresAtMs: number;
    }
  | {
      readonly phase: "added";
      readonly target: PhonePairingTarget;
      readonly deviceName: string;
    };

export interface SigoAddPhoneModule {
  snapshot(): Promise<Accessor<PhonePairingSnapshot>>;
  open(): void;
  close(): void;
  refresh(): void;
  retryStatus(): void;
  signIn(reopen: boolean): Promise<void>;
  linkComputer(): void;
  createCode(): void;
  approvePhone(deviceId: string, code: string, expiresAtMs: number): Promise<boolean>;
}
