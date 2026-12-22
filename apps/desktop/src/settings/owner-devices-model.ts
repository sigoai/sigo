import { type Accessor, cleanup, signal } from "nsh";
import type { OwnerDevices, SigoDevicesModule } from "sigo-native";

/** New devices and approval requests appear while the page is open. */
const REFRESH_MS = 5_000;

export interface OwnerDevicesModel {
  readonly data: Accessor<OwnerDevices | undefined>;
  readonly readAtMs: Accessor<number>;
  readonly readFailed: Accessor<boolean>;
  readonly actionFailed: Accessor<boolean>;
  readonly busy: Accessor<boolean>;
  readonly refresh: () => Promise<void>;
  /** `cancellable` decisions ask first, so an undone one is not a failure. */
  readonly decide: (decision: () => Promise<boolean>, cancellable?: boolean) => Promise<void>;
}

/** Reads this computer's devices while `visible`, and again after every decision. */
export function createOwnerDevicesModel(
  source: SigoDevicesModule,
  visible: Accessor<boolean>,
): OwnerDevicesModel {
  const data = signal<OwnerDevices | undefined>(undefined);
  const readAtMs = signal(Date.now());
  const readFailed = signal(false);
  const actionFailed = signal(false);
  const busy = signal(false);
  let latestRead = 0;
  let disposed = false;

  async function refresh() {
    latestRead += 1;
    const read = latestRead;
    const isCurrent = () => !disposed && read === latestRead;
    try {
      const next = await source.list();
      if (!isCurrent()) return;
      data.set(next);
      readAtMs.set(Date.now());
      readFailed.set(false);
    } catch {
      if (isCurrent()) readFailed.set(true);
    }
  }

  async function decide(decision: () => Promise<boolean>, cancellable = false) {
    if (busy()) return;
    busy.set(true);
    actionFailed.set(false);
    try {
      const done = await decision();
      if (!done && !cancellable) actionFailed.set(true);
    } catch {
      actionFailed.set(true);
    } finally {
      busy.set(false);
      await refresh();
    }
  }

  void refresh();
  const timer = setInterval(() => {
    if (visible() && !busy()) void refresh();
  }, REFRESH_MS);
  cleanup(() => {
    disposed = true;
    clearInterval(timer);
  });

  return { data, readAtMs, readFailed, actionFailed, busy, refresh, decide };
}
