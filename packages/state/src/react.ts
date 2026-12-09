import { useCallback, useRef, useSyncExternalStore } from "react";
import type { StoreApi } from "zustand/vanilla";
import { shallow } from "zustand/vanilla/shallow";

import type { KeyedStore } from "./index.ts";

export { createSigoQueryClient } from "./query-client.ts";
export { clearAccessQueries, queryKeys, type ScopeCleanupParticipant } from "./query-scope.ts";
export { createAccessLifecycle, type QueryAccessLifecycle } from "./query-lifecycle.ts";
export type {
  AccessFenceEntry,
  AccessFenceState,
  AccessFenceStore,
  AccessLifecycle,
} from "./access-lifecycle.ts";

type ReadStore<T> = Pick<StoreApi<T>, "getState" | "getInitialState"> & {
  subscribe: (listener: () => void) => () => void;
};
const unsubscribe = () => undefined;

export function useStore<T, S>(store: ReadStore<T>, selector: (state: T) => S): S {
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getInitialState()),
  );
}

export function useShallow<T, S>(selector: (state: T) => S): (state: T) => S {
  const previous = useRef<{ value: S } | undefined>(undefined);
  return (state) => {
    const selected = selector(state);
    if (previous.current && shallow(previous.current.value, selected))
      return previous.current.value;
    previous.current = { value: selected };
    return selected;
  };
}

export function useKeyedStore<K, T, S>(
  store: Pick<KeyedStore<K, T>, "get" | "subscribe">,
  key: K | null | undefined,
  selector: (state: T) => S,
  enabled = true,
): S | undefined {
  // React resubscribes when this function changes, so keep the keyed subscription stable.
  const subscribe = useCallback(
    (notify: () => void) =>
      !enabled || key == null || key === "" ? unsubscribe : store.subscribe(key, notify),
    [store, key, enabled],
  );
  const read = () => {
    if (!enabled || key == null || key === "") return undefined;
    const value = store.get(key);
    return value === undefined ? undefined : selector(value);
  };
  return useSyncExternalStore(subscribe, read, read);
}
export {
  createAccessScopeCoordinator,
  readRemoteAccessStorageKey,
  remoteEnvironmentKey,
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessScopeCleanup,
  type AccessScopeCoordinator,
  type AccessScopeLease,
  type RemoteAccessScope,
} from "./access-scope.ts";
