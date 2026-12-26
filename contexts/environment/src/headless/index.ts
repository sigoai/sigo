import { useKeyedStore, useShallow, useStore } from "@sigo/state/react";
import { useEffect } from "react";

import {
  EMPTY_INBOX_PROJECTION,
  INITIAL_ENVIRONMENT_PROJECTION,
  type AccountInboxStore,
  type ComputerInbox,
  type InboxProjection,
  type InboxProjectionStore,
  terminalStoreKey,
  type EnvironmentProjectionStore,
  type EnvironmentProjectionStoreState,
  type SpaceTabDescriptor,
} from "../client.ts";
import { tabLabel, type ProjectedTerminal } from "../contract.ts";

export type { EnvironmentProjectionState } from "../contract.ts";

const noop = () => undefined;
const idleView = {
  getState: () => INITIAL_ENVIRONMENT_PROJECTION,
  getInitialState: () => INITIAL_ENVIRONMENT_PROJECTION,
  subscribe: () => noop,
};
const idleTerminals: Pick<EnvironmentProjectionStore["terminals"], "get" | "subscribe"> = {
  get: () => undefined,
  subscribe: () => noop,
};
const emptyLabels: readonly string[] = [];

export function useEnvironmentProjection(
  store: EnvironmentProjectionStore | undefined,
  options?: { topology?: boolean; active?: boolean },
): EnvironmentProjectionStoreState;
export function useEnvironmentProjection<S>(
  store: EnvironmentProjectionStore | undefined,
  options: {
    topology?: boolean;
    active?: boolean;
    selector: (state: EnvironmentProjectionStoreState) => S;
  },
): S;
export function useEnvironmentProjection<S>(
  store: EnvironmentProjectionStore | undefined,
  options: {
    topology?: boolean;
    active?: boolean;
    selector?: (state: EnvironmentProjectionStoreState) => S;
  } = {},
): EnvironmentProjectionStoreState | S {
  const active = options.active ?? true;
  useEffect(() => {
    if (active) return store?.retain();
  }, [store, active]);
  return useStore((options.topology ? store?.topology : store?.view) ?? idleView, (state) =>
    options.selector ? options.selector(state) : state,
  );
}

export function useEnvironmentTerminal(
  store: EnvironmentProjectionStore | undefined,
  coreId: string | undefined,
  address: string | undefined,
  enabled = true,
): ProjectedTerminal | undefined {
  const key = enabled && coreId && address ? terminalStoreKey(coreId, address) : undefined;
  useEffect(() => {
    if (key !== undefined) return store?.retain();
  }, [store, key]);
  return useKeyedStore(store?.terminals ?? idleTerminals, key, (terminal) => terminal);
}

export function useEnvironmentTabLabels(
  store: EnvironmentProjectionStore | undefined,
  coreId: string | undefined,
  tabs: readonly SpaceTabDescriptor[],
  zoomedTabId: string | undefined,
): readonly string[] {
  const addresses = new Set(tabs.flatMap((tab) => tab.panes));
  const select = useShallow(() => {
    if (!coreId || tabs.length === 0) return emptyLabels;
    return tabs.map((tab) => {
      const terminals = tab.panes.flatMap((address) => {
        const terminal = store?.terminals.get(terminalStoreKey(coreId, address));
        return terminal ? [terminal] : [];
      });
      return tabLabel(tab, terminals, zoomedTabId === tab.id);
    });
  });
  return useStore(
    {
      subscribe(listener) {
        if (!store || !coreId || addresses.size === 0) return noop;
        const stops = [...addresses].map((address) =>
          store.terminals.subscribe(terminalStoreKey(coreId, address), listener),
        );
        const release = store.retain();
        return () => {
          for (const stop of stops) stop();
          release();
        };
      },
      getState: () => select(undefined),
      getInitialState: () => emptyLabels,
    },
    (state) => state,
  );
}

export function useEnvironmentProjectionList(
  stores: readonly (EnvironmentProjectionStore | undefined)[],
  topology = false,
  /** False reads each store's current state without retaining it, so no stream is started. */
  follow = true,
): readonly EnvironmentProjectionStoreState[] {
  const views = stores.map((store) => (topology ? store?.topology : store?.view) ?? idleView);
  const select = useShallow(() => views.map((view) => view.getState()));
  const initial = useShallow(() => views.map((view) => view.getInitialState()));
  return useStore(
    {
      subscribe(listener) {
        const unsubscribe = views.map((view) => view.subscribe(listener));
        const release = follow ? stores.map((store) => store?.retain()) : [];
        return () => {
          unsubscribe.forEach((stop) => stop());
          release.forEach((stop) => stop?.());
        };
      },
      getState: () => select(undefined),
      getInitialState: () => initial(undefined),
    },
    (state) => state,
  );
}

export function useAccountInbox<T>(store: AccountInboxStore<T>): readonly ComputerInbox<T>[] {
  return useStore(
    {
      subscribe: store.subscribe,
      getState: store.snapshot,
      getInitialState: store.initialSnapshot,
    },
    (state) => state,
  );
}

/** Retain the selected Environment Inbox projections and return snapshots in display order. */
export function useInboxProjections<T>(
  stores: readonly (InboxProjectionStore<T> | undefined)[],
  /** False reads each store's last snapshot without following its stream (no request is started). */
  follow = true,
): readonly InboxProjection<T>[] {
  const select = useShallow(() =>
    stores.map((store) => store?.getState() ?? EMPTY_INBOX_PROJECTION),
  );
  const initial = useShallow(() => stores.map(() => EMPTY_INBOX_PROJECTION));
  return useStore(
    {
      subscribe(listener) {
        const unsubscribe = stores.map((store) => store?.subscribe(listener));
        const release = follow ? stores.map((store) => store?.retain()) : [];
        return () => {
          unsubscribe.forEach((stop) => stop?.());
          release.forEach((stop) => stop?.());
        };
      },
      getState: () => select(undefined),
      getInitialState: () => initial(undefined),
    },
    (state) => state,
  );
}

export { useConnectionNotice, type ConnectionNoticePhase } from "./connection-notice.ts";
export { useComputerUpdate } from "./computer-update.ts";
