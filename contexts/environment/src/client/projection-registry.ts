import type { EnvironmentProjectionStore, EnvironmentRefusal } from "./projection-store.ts";

/** Store hooks the registry owns; the shell must forward them to its projection store. */
export interface ProjectionRegistryHooks {
  onFirstRetain(): void;
  onDispose(): void;
}

export interface ProjectionRegistryAccess {
  readonly signal: AbortSignal;
}

export interface ProjectionRegistryOptions<
  C extends object,
  A extends ProjectionRegistryAccess,
  P = void,
> {
  /** Connections with the same key share one committed store. */
  keyOf(connection: C): string;
  /** Build the shell's store with its own transport and options, forwarding `hooks`. `params` come from the `get` call that created the candidate. */
  create(connection: C, hooks: ProjectionRegistryHooks, params: P): EnvironmentProjectionStore;
  accessOf(connection: C): A | undefined;
  /** Run `onEnd` once the access lease ends; returns an untrack function. */
  track(access: A, onEnd: () => void): () => void;
  /** Map an access abort reason to the refusal shown on the signed-out store. */
  refusalOf(reason: unknown): EnvironmentRefusal | undefined;
}

export interface ProjectionRegistry<C extends object, P = void> {
  /** Share the warm projection for a connection. Only a retained observer commits its replacement. */
  get(connection: C, params: P): EnvironmentProjectionStore;
  peek(connection: C): EnvironmentProjectionStore | undefined;
  /** Dispose every committed store and forget all candidates. */
  reset(): void;
  committed(): Iterable<EnvironmentProjectionStore>;
}

/**
 * Decide which projection store each connection uses: a candidate commits on its first retain,
 * retires the previous committed store for the same key, and signs out when its access lease ends.
 */
export function createProjectionRegistry<
  C extends object,
  A extends ProjectionRegistryAccess,
  P = void,
>(options: ProjectionRegistryOptions<C, A, P>): ProjectionRegistry<C, P> {
  const stores = new Map<string, EnvironmentProjectionStore>();
  let candidates = new WeakMap<C, EnvironmentProjectionStore>();

  function get(connection: C, params: P): EnvironmentProjectionStore {
    const existing = candidates.get(connection);
    if (existing) return existing;
    const key = options.keyOf(connection);
    const access = options.accessOf(connection);
    let stopAccess: (() => void) | undefined;
    function signOut(): void {
      if (store.getSnapshot().status !== "refused")
        store.signOut(options.refusalOf(access?.signal.reason));
    }
    const store = options.create(
      connection,
      {
        onFirstRetain() {
          if (access?.signal.aborted) {
            signOut();
            return;
          }
          const previous = stores.get(key);
          stores.set(key, store);
          if (access) stopAccess = options.track(access, signOut);
          previous?.retire();
        },
        onDispose: () => stopAccess?.(),
      },
      params,
    );
    candidates.set(connection, store);
    if (access?.signal.aborted) signOut();
    return store;
  }

  return {
    get,
    peek: (connection) => candidates.get(connection),
    reset() {
      const committed = [...stores.values()];
      stores.clear();
      candidates = new WeakMap();
      for (const store of committed) store.dispose();
    },
    committed: () => stores.values(),
  };
}
