// Inbox visibility flags: loading, empty, failure, and zero-computer guide gating.
import type { ComputerInbox } from "./account-inbox-feed.ts";

export function inboxVisibility({
  computersState,
  inboxes,
  hasEntries,
  degradedCount,
  loading,
  refusedCount,
  unreachableCount,
}: {
  readonly computersState: InboxComputersState | undefined;
  readonly inboxes: readonly ComputerInbox[];
  readonly hasEntries: boolean;
  readonly degradedCount: number;
  readonly loading: number;
  readonly refusedCount: number;
  readonly unreachableCount: number;
}) {
  const computersLoaded = computersState?.loaded ?? true;
  const computersFailed =
    Boolean(computersState?.failed) && !computersLoaded && inboxes.length === 0;
  const loadingComputers = !computersLoaded && !computersFailed && inboxes.length === 0;
  const waiting = loadingComputers || (!hasEntries && degradedCount === 0 && loading > 0);
  const showEmpty =
    !waiting &&
    !computersFailed &&
    !hasEntries &&
    degradedCount === 0 &&
    refusedCount === 0 &&
    unreachableCount === 0;
  const accountName = computersState?.accountName;
  const onConfirmDevice = computersState?.onConfirmDevice;
  return {
    computersFailed,
    waiting,
    showEmpty,
    accountName,
    onConfirmDevice,
    showNoComputerGuide:
      showEmpty &&
      inboxes.length === 0 &&
      accountName !== undefined &&
      onConfirmDevice !== undefined,
  };
}

/** Account computer list loading and onboarding state for InboxScreen. */
export interface InboxComputersState {
  /** False while the account computer list is still loading so the zero-computer guide does not flash. */
  loaded: boolean;
  /** True when `/v1/account/environments` failed to load (excluding session expiry). */
  failed: boolean;
  /** Refetch the account computer list. */
  onRetry: () => void;
  /** Signed-in account name shown in the zero-computer guide. */
  accountName?: string | undefined;
  /** Confirm the `sigo login` device code on this phone from the zero-computer guide. */
  onConfirmDevice?: (() => void) | undefined;
}
