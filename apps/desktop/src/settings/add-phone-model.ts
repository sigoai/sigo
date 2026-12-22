import { type Accessor, cleanup, effect, signal } from "nsh";
import {
  type AccountSnapshot,
  type PhonePairingSnapshot,
  SigoAddPhone,
  SigoDevices,
} from "sigo-native";

export interface PhonePairingActions {
  readonly snapshot: Accessor<PhonePairingSnapshot>;
  readonly refresh: () => void;
  readonly retryStatus: () => void;
  readonly createCode: () => void;
  readonly linkComputer: () => void;
  readonly approvePhone: (id: string, code: string, expires: number) => Promise<boolean>;
  readonly denyPhone: (id: string) => Promise<boolean>;
}

// Subscribe once for the application so repeated openings reuse the same native watch.
let pairingSnapshot: Promise<Accessor<PhonePairingSnapshot>> | undefined;

function subscribeToPhonePairing() {
  pairingSnapshot ??= SigoAddPhone.snapshot().catch((error: unknown) => {
    pairingSnapshot = undefined;
    throw error;
  });
  return pairingSnapshot;
}

/** Follows one attempt while its page is open. */
export function createPhonePairing(account?: Accessor<AccountSnapshot>): PhonePairingActions {
  const nativeSnapshot = signal<Accessor<PhonePairingSnapshot>>(() => ({ phase: "checking" }));
  const error = signal(false);
  let disposed = false;
  let opened = false;
  let lastScope = "";

  function dispatch(action: () => void) {
    error.set(false);
    try {
      action();
    } catch {
      error.set(true);
    }
  }

  cleanup(() => {
    disposed = true;
    if (opened) SigoAddPhone.close();
  });

  dispatch(() => {
    SigoAddPhone.open();
    opened = true;
    void subscribeToPhonePairing()
      .then((snapshot) => {
        if (!disposed) nativeSnapshot.set(snapshot);
      })
      .catch(() => {
        if (!disposed) error.set(true);
      });
  });

  effect(() => {
    const current = account?.();
    const scope = current
      ? JSON.stringify([current.phase, current.accountId, current.serviceOrigin])
      : "";
    if (scope !== lastScope && lastScope && opened) dispatch(() => SigoAddPhone.refresh());
    lastScope = scope;
  });

  return {
    snapshot: () => (error() ? { phase: "failed" } : nativeSnapshot()()),
    approvePhone: (id, code, expires) => SigoAddPhone.approvePhone(id, code, expires),
    denyPhone: (id) => SigoDevices.deny(id),
    createCode: () => dispatch(() => SigoAddPhone.createCode()),
    linkComputer: () => dispatch(() => SigoAddPhone.linkComputer()),
    refresh: () => dispatch(() => SigoAddPhone.refresh()),
    retryStatus: () => dispatch(() => SigoAddPhone.retryStatus()),
  };
}
