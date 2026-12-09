import {
  createStore as createVanillaStore,
  type StateCreator,
  type StoreApi,
} from "zustand/vanilla";

const registered = new Set<() => void>();

export interface StoreOptions {
  /** Register device preferences for test reset. Session state belongs to its owning scope. */
  register?: boolean;
}

export interface ManagedStore<T> extends StoreApi<T> {
  dispose(): void;
}

export function createStore<T>(
  initializer: StateCreator<T>,
  options?: StoreOptions,
): ManagedStore<T> {
  const store = createVanillaStore(initializer);
  const subscriptions = new Set<() => void>();
  const subscribe = store.subscribe;
  let disposed = false;
  store.subscribe = (listener) => {
    if (disposed) return () => undefined;
    const unsubscribe = subscribe(listener);
    const remove = () => {
      subscriptions.delete(remove);
      unsubscribe();
    };
    subscriptions.add(remove);
    return remove;
  };
  const { getInitialState, setState } = store;
  function clearSubscriptions() {
    for (const remove of subscriptions) remove();
  }
  function reset() {
    clearSubscriptions();
    setState(getInitialState(), true);
  }
  if (options?.register) registered.add(reset);
  return Object.assign(store, {
    dispose() {
      disposed = true;
      clearSubscriptions();
      registered.delete(reset);
    },
  });
}

export function resetRegisteredStores(): void {
  for (const reset of registered) reset();
}
