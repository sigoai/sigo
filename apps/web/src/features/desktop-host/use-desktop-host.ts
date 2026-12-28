import type { DesktopBridgeAccountSnapshot, DesktopBridgeUpdate } from "@sigo/desktop-bridge";
import { useStore } from "@sigo/state/react";
import { createContext, use } from "react";

import type { DesktopHost } from "./desktop-host.ts";
import type { WebTabPoolState } from "./desktop-web-tab-pool-state.ts";

/**
 * Provides the router-detected `DesktopHost` (`host: "desktop"`) to descendant components.
 * Defaults to `undefined` in browser mode, Electron mode, and isolated component tests.
 */
export const DesktopHostContext = createContext<DesktopHost | undefined>(undefined);

const EMPTY_STORE = {
  subscribe: () => () => undefined,
  getState: () => undefined,
  getInitialState: () => undefined,
};

/** Reads the `host: "desktop"` Web surface host (undefined in browser, Electron, or isolated component renders). */
export function useDesktopHost(): DesktopHost | undefined {
  return use(DesktopHostContext);
}

/** Subscribes to in-memory bridged Account JWT status updates without touching `localStorage`. */
export function useDesktopHostSnapshot(
  desktopHost: DesktopHost | undefined,
): DesktopBridgeAccountSnapshot | undefined {
  return useStore(
    desktopHost
      ? {
          subscribe: (listener) => desktopHost.subscribe(listener),
          getState: () => desktopHost.getSnapshot(),
          getInitialState: () => desktopHost.getSnapshot(),
        }
      : EMPTY_STORE,
    (snapshot) => snapshot,
  );
}

/** Subscribes to the bounded mounted Web tab pool state owned by `DesktopHost`. */
export function useDesktopHostTabPool(desktopHost: DesktopHost): WebTabPoolState {
  return useStore(
    {
      subscribe: (listener) => desktopHost.subscribeTabPool(listener),
      getState: () => desktopHost.getTabPool(),
      getInitialState: () => desktopHost.getTabPool(),
    },
    (pool) => pool,
  );
}

/** How far Desktop is with its next version; undefined in a browser, which only has to reload. */
export function useDesktopUpdate(
  desktopHost: DesktopHost | undefined,
): DesktopBridgeUpdate | undefined {
  return useStore(
    desktopHost
      ? {
          subscribe: desktopHost.update.subscribe,
          getState: desktopHost.update.get,
          getInitialState: desktopHost.update.get,
        }
      : EMPTY_STORE,
    (update) => update,
  );
}
