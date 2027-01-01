import { type Accessor, cleanup, effect, signal } from "nsh";
import {
  type AccountSnapshot,
  type InboxDeviceApproval,
  type PhonePairingSnapshot,
  SigoAddPhone,
  SigoDevices,
} from "sigo-native";

import { deviceRequests } from "../account/device-approvals.ts";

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

  return withDeviceRequests({
    snapshot: () => (error() ? { phase: "failed" } : nativeSnapshot()()),
    approvePhone: (id, code, expires) => SigoAddPhone.approvePhone(id, code, expires),
    denyPhone: (id) => SigoDevices.deny(id),
    createCode: () => dispatch(() => SigoAddPhone.createCode()),
    linkComputer: () => dispatch(() => SigoAddPhone.linkComputer()),
    refresh: () => dispatch(() => SigoAddPhone.refresh()),
    retryStatus: () => dispatch(() => SigoAddPhone.retryStatus()),
  });
}

/**
 * A phone that signed in by itself asks without the code of this page. The main window leaves its
 * request to this page too, so it is shown in place of the code.
 */
export function withDeviceRequests(
  pairing: PhonePairingActions,
  requests: Accessor<readonly InboxDeviceApproval[]> = deviceRequests,
  source: Pick<typeof SigoDevices, "approve" | "deny"> = SigoDevices,
): PhonePairingActions {
  /** The list of requests can still have a device for a moment after its answer. */
  const answered = signal("");
  const letIn = signal<string | null>(null);

  const request = () => requests().find(({ deviceId }) => deviceId !== answered());
  const snapshot = (): PhonePairingSnapshot => {
    const own = pairing.snapshot();
    switch (own.phase) {
      case "ready":
      case "creating":
      case "waiting":
      case "expired": {
        const { target } = own;
        const asks = request();
        if (asks) {
          const { deviceId, name, code, expiresAtMs } = asks;
          return { phase: "pending", target, deviceId, deviceName: name, code, expiresAtMs };
        }
        const deviceName = letIn();
        return deviceName === null ? own : { phase: "added", target, deviceName };
      }
      default:
        return own;
    }
  };
  const answer = async (id: string, decision: Promise<boolean>, name: string | null) => {
    const done = await decision;
    if (done) {
      letIn.set(name);
      answered.set(id);
    }
    return done;
  };
  const isOwn = () => pairing.snapshot().phase === "pending";

  return {
    ...pairing,
    snapshot,
    approvePhone: (id, code, expires) =>
      isOwn()
        ? answer(id, pairing.approvePhone(id, code, expires), null)
        : answer(id, source.approve(id, code, expires), request()?.name ?? ""),
    denyPhone: (id) => answer(id, isOwn() ? pairing.denyPhone(id) : source.deny(id), null),
    refresh: () => {
      letIn.set(null);
      pairing.refresh();
    },
  };
}
