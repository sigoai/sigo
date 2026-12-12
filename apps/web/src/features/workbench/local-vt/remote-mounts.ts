// Mount policy for remote environments (ADR-0028 "Mount policy", SIGO-293): local terminals stay mounted; Relay environments have
// limited bandwidth and decide which terminals stay mounted here --
// - terminals currently viewed stay mounted;
// - all terminals in the current Space stay mounted;
// - additionally keep `recent` most recently viewed terminals (default 8).
// Per-environment traffic limit (2 MB/s) is only declared here: the data channel worker sends a budget record when opening the Relay tunnel,
// and Host daemon defers forwarding accordingly (review B9). One policy per environment. Authorization is still enforced by Host daemon per device
// identity (observe proof on the data channel, ending immediately on revocation); this module only decides mount state.
// React-free: pane connections acquire a lease per terminal address and are notified of mount changes via callback.

export const REMOTE_RECENT_MOUNTS = 8;
/** Output traffic cap per remote environment: declared when opening a Relay data channel and enforced by Host daemon. */
export const REMOTE_BUDGET_BYTES_PER_SECOND: number = 2 * 1024 * 1024;

export interface RemoteMountLease {
  /** Whether the data stream should be mounted right now. */
  readonly mounted: boolean;
  /** User viewed it (pane became foreground-visible or clicked): counts as recently visited and remounts even if traffic-throttled. */
  viewed(): void;
  /** Whether the pane is currently displayed; becoming visible also counts as viewed. */
  setVisible(visible: boolean): void;
  release(): void;
}

export interface RemoteMountSnapshot {
  readonly mounted: readonly string[];
  /** Terminals whose first screen is already available locally. */
  readonly ready: readonly string[];
}

interface Entry {
  readonly leases: Set<Lease>;
  mounted: boolean;
}

interface Lease {
  readonly address: string;
  readonly onChange: (mounted: boolean) => void;
  /** User clicked it and is waiting for readiness: take control at pane size first so redraw completes before switching (avoids blank flash on reflow). */
  readonly onPrepare?: () => void;
  visible: boolean;
}

export class RemoteMountPolicy {
  readonly #recent: number;
  readonly #entries = new Map<string, Entry>();
  #space: ReadonlySet<string> = new Set();
  readonly #spaces = new Map<string, ReadonlySet<string>>();
  /** View order: higher values are more recent. */
  readonly #viewed = new Map<string, number>();
  #sequence = 0;
  readonly #ready = new Set<string>();
  readonly #waiters = new Set<{
    readonly addresses: readonly string[];
    readonly resolve: (ready: boolean) => void;
  }>();

  constructor(options: { recent?: number } = {}) {
    this.#recent = options.recent ?? REMOTE_RECENT_MOUNTS;
  }

  /** Acquired per pane connection: multiple panes for the same terminal share one mount decision. */
  lease(
    address: string,
    onChange: (mounted: boolean) => void,
    onPrepare?: () => void,
  ): RemoteMountLease {
    const lease: Lease = { address, onChange, ...(onPrepare && { onPrepare }), visible: false };
    let entry = this.#entries.get(address);
    if (!entry) {
      entry = { leases: new Set(), mounted: false };
      this.#entries.set(address, entry);
    }
    entry.leases.add(lease);
    entry.mounted = this.#wanted(address);
    // A switch is already waiting on this terminal (the pane mounted after the click, e.g. the first open of another
    // computer): prepare it like the panes that existed at click time, so its first screen is complete at pane size.
    if (onPrepare && this.#awaited(address)) onPrepare();
    const mounted = () => this.#entries.get(address)?.mounted ?? false;
    return {
      get mounted() {
        return mounted();
      },
      viewed: () => this.visit(address),
      setVisible: (visible) => {
        if (lease.visible === visible) return;
        lease.visible = visible;
        if (visible) this.visit(address);
        else this.#settle();
      },
      release: () => {
        const current = this.#entries.get(address);
        if (!current?.leases.delete(lease)) return;
        if (!current.leases.size) this.#entries.delete(address);
        this.#settle();
      },
    };
  }

  /**
   * Terminals in the current Space (`group` distinguishes different cores on the same environment; each core's current Space counts).
   */
  setSpace(addresses: ReadonlySet<string>, group = ""): void {
    if (addresses.size) this.#spaces.set(group, addresses);
    else this.#spaces.delete(group);
    const space = new Set<string>();
    for (const set of this.#spaces.values()) for (const address of set) space.add(address);
    this.#space = space;
    this.#settle();
  }

  /** Mark this terminal as viewed (also used to pre-mount unmounted targets before switching). */
  visit(address: string): void {
    this.#viewed.set(address, ++this.#sequence);
    this.#settle();
  }

  /** Whether a terminal's complete first screen is available locally (mounted and replay finished; false after unmount or disconnect). */
  screenReady(address: string, ready: boolean): void {
    if (ready) this.#ready.add(address);
    else this.#ready.delete(address);
    if (!ready) return;
    for (const waiter of this.#waiters)
      if (waiter.addresses.every((item) => this.#ready.has(item))) {
        this.#waiters.delete(waiter);
        waiter.resolve(true);
      }
  }

  isReady(address: string): boolean {
    return this.#ready.has(address);
  }

  /**
   * Wait for first screens before switching to these terminals (sole wait in the system): mark them viewed (unmounted ones mount immediately),
   * ask panes to prepare (take control at pane size; panes leased while the wait is pending are prepared on lease), and resolve true once all are ready;
   * resolve false if `signal` aborts (user clicked elsewhere).
   */
  whenReady(addresses: readonly string[], signal: AbortSignal): Promise<boolean> {
    for (const address of addresses) {
      this.visit(address);
      for (const lease of this.#entries.get(address)?.leases ?? []) lease.onPrepare?.();
    }
    if (addresses.every((address) => this.#ready.has(address))) return Promise.resolve(true);
    if (signal.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const waiter = { addresses, resolve };
      this.#waiters.add(waiter);
      signal.addEventListener(
        "abort",
        () => {
          if (this.#waiters.delete(waiter)) resolve(false);
        },
        { once: true },
      );
    });
  }

  /** Whether a pending `whenReady` waits on this terminal. */
  #awaited(address: string): boolean {
    for (const waiter of this.#waiters) if (waiter.addresses.includes(address)) return true;
    return false;
  }

  snapshot(): RemoteMountSnapshot {
    return {
      mounted: [...this.#entries].filter(([, entry]) => entry.mounted).map(([address]) => address),
      ready: [...this.#ready],
    };
  }

  #visible(address: string): boolean {
    const entry = this.#entries.get(address);
    return !!entry && [...entry.leases].some((lease) => lease.visible);
  }

  /** Up to `recent` most recently viewed terminals (only counting those that still have panes). */
  #recentSet(): Set<string> {
    const ranked = [...this.#viewed]
      .filter(([address]) => this.#entries.has(address))
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, this.#recent);
    return new Set(ranked.map(([address]) => address));
  }

  #wanted(address: string, recent = this.#recentSet()): boolean {
    if (this.#visible(address)) return true;
    return this.#space.has(address) || recent.has(address);
  }

  #settle() {
    const recent = this.#recentSet();
    const changed: Entry[] = [];
    for (const [address, entry] of this.#entries) {
      const mounted = this.#wanted(address, recent);
      if (mounted === entry.mounted) continue;
      entry.mounted = mounted;
      changed.push(entry);
    }
    for (const entry of changed) for (const lease of entry.leases) lease.onChange(entry.mounted);
  }
}

/** Key for a terminal in the policy: different cores on the same environment may share terminal addresses. */
export function remoteMountKey(coreId: string, address: string): string {
  return `${coreId}\u0000${address}`;
}

const policies = new Map<string, RemoteMountPolicy>();
/** Acceptance telemetry (dev server and test builds only): e2e reads mount and traffic state per environment. */
const snapshots: Record<string, () => RemoteMountSnapshot> = {};

/** Mount policy for a remote environment (shared per environment). */
export function remoteMountPolicy(environmentId: string): RemoteMountPolicy {
  let policy = policies.get(environmentId);
  if (!policy) {
    const created = new RemoteMountPolicy();
    policies.set(environmentId, created);
    policy = created;
    if (import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1") {
      snapshots[environmentId] = () => created.snapshot();
      Reflect.set(globalThis, "sigoRemoteMounts", snapshots);
    }
  }
  return policy;
}
