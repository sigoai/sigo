import { cleanup, signal } from "nsh";
import type { InboxDeviceApproval } from "sigo-native";

const POLL_MS = 2_000;

const waiting = signal<readonly InboxDeviceApproval[]>([]);

/** Devices that ask to use this computer, for every window of the app. */
export function deviceRequests(): readonly InboxDeviceApproval[] {
  return waiting();
}

/**
 * Keeps `deviceRequests` current while the main window is open.
 * shortcut: asks the Host every 2 seconds, subscribe when it publishes these requests.
 */
export function watchDeviceApprovals(
  load: (() => Promise<readonly InboxDeviceApproval[]>) | undefined,
): void {
  if (!load) return;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    const next = await load().catch(() => []);
    if (closed) return;
    if (next.length > 0 || waiting().length > 0) waiting.set(next);
    timer = setTimeout(() => void refresh(), POLL_MS);
  };
  timer = setTimeout(() => void refresh(), 0);
  cleanup(() => {
    closed = true;
    clearTimeout(timer);
    waiting.set([]);
  });
}
