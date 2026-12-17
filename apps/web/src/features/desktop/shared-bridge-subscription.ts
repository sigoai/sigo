import type { QueryClient } from "@tanstack/react-query";

import type { DesktopWorkbench } from "./desktop-workbench.ts";

interface SharedSubscription {
  count: number;
  readonly unsubscribe: () => void;
}

/**
 * Ref-counted Desktop bridge subscription keyed by `(desktop, queryClient)`: however many components use it, one IPC
 * listener is registered, and it ends with the last of them.
 */
export function sharedBridgeSubscription(
  subscribe: (desktop: DesktopWorkbench, queryClient: QueryClient) => () => void,
): (desktop: DesktopWorkbench, queryClient: QueryClient) => () => void {
  const subscriptions = new WeakMap<DesktopWorkbench, WeakMap<QueryClient, SharedSubscription>>();
  return (desktop, queryClient) => {
    const byClient = subscriptions.get(desktop) ?? new WeakMap<QueryClient, SharedSubscription>();
    subscriptions.set(desktop, byClient);
    const entry = byClient.get(queryClient) ?? {
      count: 0,
      unsubscribe: subscribe(desktop, queryClient),
    };
    byClient.set(queryClient, entry);
    entry.count += 1;
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      entry.count -= 1;
      if (entry.count > 0) return;
      byClient.delete(queryClient);
      entry.unsubscribe();
    };
  };
}
