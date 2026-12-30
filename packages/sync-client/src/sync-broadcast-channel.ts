import type { SyncBroadcastChannel } from "./tab-coordinator.ts";
export function createDefaultBroadcastChannel(name: string): SyncBroadcastChannel | null {
  if (typeof globalThis.BroadcastChannel === "undefined") return null;
  const channel = new globalThis.BroadcastChannel(name);
  const wrappers = new Map<(event: { readonly data: unknown }) => void, EventListener>();
  return {
    postMessage: (message) => {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel.postMessage takes a single message argument with no targetOrigin.
      channel.postMessage(message);
    },
    addEventListener: (type, listener) => {
      const wrapped: EventListener = (event) => {
        const data: unknown = "data" in event ? Reflect.get(event, "data") : undefined;
        listener({ data });
      };
      wrappers.set(listener, wrapped);
      channel.addEventListener(type, wrapped);
    },
    removeEventListener: (type, listener) => {
      const wrapped = wrappers.get(listener);
      if (wrapped) {
        wrappers.delete(listener);
        channel.removeEventListener(type, wrapped);
      }
    },
    close: () => {
      wrappers.clear();
      channel.close();
    },
  };
}
