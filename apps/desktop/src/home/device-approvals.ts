import { type Accessor, cleanup, signal } from "nsh";
import type { InboxDeviceApproval } from "sigo-native";

const POLL_MS = 2_000;

/**
 * Devices that ask to use this computer, while the window is open.
 * shortcut: asks the Host every 2 seconds, subscribe when it publishes these requests.
 */
export function watchDeviceApprovals(
  load: (() => Promise<readonly InboxDeviceApproval[]>) | undefined,
): Accessor<readonly InboxDeviceApproval[]> {
  const requests = signal<readonly InboxDeviceApproval[]>([]);
  if (!load) return requests;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    const next = await load().catch(() => []);
    if (closed) return;
    if (next.length > 0 || requests().length > 0) requests.set(next);
    timer = setTimeout(() => void refresh(), POLL_MS);
  };
  timer = setTimeout(() => void refresh(), 0);
  cleanup(() => {
    closed = true;
    clearTimeout(timer);
  });
  return requests;
}
