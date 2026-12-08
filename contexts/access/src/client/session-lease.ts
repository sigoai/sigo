// Device-side AccessSession bookkeeping shared by Web and mobile (React-free). The Environment issues the
// session in an (encrypted) response header and binds every challenge to the session that requested it, so a
// proof-bearing request (fetch challenge + present proof) must run on one pinned session even if the current
// session rotates in between. On cold start several flows (directory, Inbox, terminal data channel) discover
// the missing session at once: their joins coalesce into one, and a request rejected on a session that has
// already been replaced skips joining again so it does not strand proofs signed under the newer session.

/** Where this device keeps the AccessSession token: memory on mobile, the tab's sessionStorage on Web. */
export interface AccessSessionStore {
  read(): string | null;
  write(session: string | null): void;
}

/** In-memory store: the session lives only as long as the connection object. */
export function memorySessionStore(): AccessSessionStore {
  let session: string | null = null;
  return {
    read: () => session,
    write(next) {
      session = next;
    },
  };
}

/** The session pinned for one proof-bearing request. */
export interface AccessSessionLease {
  readonly session: string | null;
}

export interface AccessSessionKeeper<Joined> {
  /** Session sent with requests that are not pinned to a lease. */
  current: () => string | null;
  /** Apply the session header of an Environment response: a string replaces it, null clears it, undefined keeps it. */
  accept: (session: string | null | undefined) => void;
  /** Pin the current session: fetch the challenge and present the proof on this lease. */
  lease: () => AccessSessionLease;
  /**
   * Establish a new AccessSession. Concurrent calls share one join. `stale` is the lease a rejected request used:
   * if the current session has moved on since, another join already replaced it, so this returns undefined
   * without joining and the caller retries on a fresh lease.
   */
  join: (signal: AbortSignal, stale?: AccessSessionLease) => Promise<Joined | undefined>;
}

export interface AccessSessionKeeperOptions<Joined> {
  store?: AccessSessionStore;
  /** Run the join flow (`/api/connect` or grant redemption) on the unpinned current session. */
  join(signal: AbortSignal): Promise<Joined>;
}

/** Await a shared promise, rejecting early if the caller's signal aborts (without affecting other waiters). */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const leave = () => reject(signal.reason);
    signal.addEventListener("abort", leave, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
  });
}

/** An in-flight join: aborted only once every waiter has aborted. */
interface JoinFlight<Joined> {
  promise: Promise<Joined>;
  controller: AbortController;
  waiters: number;
}

export function accessSessionKeeper<Joined>(
  options: AccessSessionKeeperOptions<Joined>,
): AccessSessionKeeper<Joined> {
  const store = options.store ?? memorySessionStore();
  let joining: JoinFlight<Joined> | undefined;

  function startJoin(): JoinFlight<Joined> {
    const controller = new AbortController();
    const flight: JoinFlight<Joined> = {
      controller,
      waiters: 0,
      promise: options.join(controller.signal),
    };
    const settle = () => {
      if (joining === flight) joining = undefined;
    };
    flight.promise.then(settle, settle);
    return flight;
  }

  return {
    current: () => store.read(),
    accept(session) {
      if (session !== undefined) store.write(session);
    },
    lease: () => ({ session: store.read() }),
    async join(signal, stale) {
      if (stale && stale.session !== store.read()) return undefined;
      joining ??= startJoin();
      const flight = joining;
      flight.waiters += 1;
      try {
        return await abortable(flight.promise, signal);
      } finally {
        flight.waiters -= 1;
        if (flight.waiters === 0 && signal.aborted) flight.controller.abort();
      }
    },
  };
}
