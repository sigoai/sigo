import type {
  CoreSessions,
  EnvironmentProjection,
  EnvironmentTerminalDelta,
} from "@sigo/environment/server";

import { rebuildSharedCores, type RebuildHost } from "./agent-projection-rebuild.ts";
import { applyIncrementalTitle } from "./agent-projection-title.ts";
import {
  DIRECT_DELTA_EVENTS,
  IGNORED_EVENTS,
  RETRY_MAX_MS,
  RETRY_MIN_MS,
  inboxItemKey,
  mergeTerminalFacts,
  parseRawTerminal,
  wait,
  type FollowedCore,
  type PlacementWatcher,
  type SharedHostCore,
  type WatchPlacements,
} from "./agent-projection-types.ts";
import {
  coreTerminalSchema,
  projectInbox,
  type CoreTerminals,
  type InboxProjectionOrigin,
  type ProjectedInbox,
} from "./core-inbox.ts";

export * from "./agent-projection-types.ts";

/**
 * Agent projection: subscribes directly to the shared `EnvironmentProjection` event source (SIGO-261 / SIGO-264),
 * with zero extra `events.subscribe` connections and zero steady-state 5s `terminal.list` polling.
 * Replaces with a fresh snapshot marked with `origin` (`"snapshot"` / `"missed"` / `"event"`) on `missed` or reconnect,
 * and lazily backfills missing event fields (such as `status_ms`) via `terminal.get` on the shared session with strict stale-overwrite and resurrection guards.
 */
export class AgentProjection {
  readonly #coreSessions: CoreSessions;
  readonly #environmentId: string;
  readonly #cores = new Map<string, FollowedCore>();
  readonly #hosts = new Map<string, SharedHostCore>();
  readonly #placements = new Map<string, PlacementWatcher>();
  readonly #listeners = new Set<() => void>();
  readonly #entryIndex = new Map<string, number>();
  readonly #fallbackIndex = new Map<string, number>();
  #projected: ProjectedInbox | undefined;
  #rescan = new AbortController();
  readonly #watchPlacements: WatchPlacements | undefined;

  constructor(
    coreSessions: CoreSessions,
    environmentId: string,
    watchPlacements?: WatchPlacements,
  ) {
    this.#coreSessions = coreSessions;
    this.#environmentId = environmentId;
    this.#watchPlacements = watchPlacements;
  }

  /** Current projection; undefined until at least one core connects. */
  current(): ProjectedInbox | undefined {
    return this.#projected;
  }

  /**
   * Working directories per terminal on this core (address -> cwd); repository projection uses this to infer the Space's repo.
   * Live terminals prefer foreground cwd; terminals without a foreground process and finished terminals fall back to directory/fact `cwd` (SIGO-195 review C3):
   * Spaces created by Herdr/rodeo have no folder, so placement must still resolve after the terminal exits or core order writebacks stall indefinitely.
   */
  cwds(coreId: string): ReadonlyMap<string, string> {
    const cwds = new Map<string, string>();
    for (const core of this.#cores.values()) {
      if (core.coreId !== coreId) continue;
      for (const terminal of core.terminals.values()) {
        const cwd =
          terminal.state === "live" ? (terminal.foreground?.cwd ?? terminal.cwd) : terminal.cwd;
        if (cwd) cwds.set(terminal.address, cwd);
      }
    }
    return cwds;
  }

  /** Invoke listener whenever the projection changes; returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Re-resolve the socket source immediately (e.g. after switching core). */
  refresh(): void {
    this.#rescan.abort();
  }

  async run(signal: AbortSignal): Promise<void> {
    const projection = this.#coreSessions.projection;
    if (!projection) {
      throw new Error(
        "AgentProjection requires CoreSessions with shared EnvironmentProjection enabled.",
      );
    }
    await this.#runShared(projection, signal);
  }

  async #runShared(projection: EnvironmentProjection, signal: AbortSignal): Promise<void> {
    const unsubscribe = projection.subscribeDeltas((delta) => {
      if (signal.aborted) return;
      this.#applySharedDelta(projection, delta, signal);
    });
    try {
      for (const existing of projection.currentDeltas()) {
        if (signal.aborted) break;
        this.#applySharedDelta(projection, existing, signal);
      }
      let delay = RETRY_MIN_MS;
      while (!signal.aborted) {
        const wake = (this.#rescan = new AbortController()).signal;
        if (this.#hosts.size === 0) {
          try {
            await projection.ensureReady(signal);
            delay = RETRY_MIN_MS;
            if (this.#hosts.size === 0) {
              for (const existing of projection.currentDeltas()) {
                this.#applySharedDelta(projection, existing, signal);
              }
            }
          } catch {
            if (signal.aborted) break;
            await wait(delay, signal, wake);
            delay = wake.aborted ? RETRY_MIN_MS : Math.min(delay * 2, RETRY_MAX_MS);
            continue;
          }
        }
        // Shared event source is ready: zero steady-state polling, waking only on external refresh() (e.g. core switch) or stop.
        await wait(undefined, signal, wake);
        if (wake.aborted && !signal.aborted) {
          delay = RETRY_MIN_MS;
          try {
            await projection.ensureReady(signal);
          } catch {
            // Re-enter backoff retry loop if the new source is temporarily unreachable.
          }
        }
      }
    } finally {
      unsubscribe();
      for (const host of this.#hosts.values()) host.refreshController.abort();
      this.#hosts.clear();
      for (const watcher of this.#placements.values()) watcher.controller.abort();
      this.#placements.clear();
    }
  }

  #applySharedDelta(
    projection: EnvironmentProjection,
    delta: EnvironmentTerminalDelta,
    signal: AbortSignal,
  ): void {
    if (delta.removed) {
      const existing = this.#hosts.get(delta.coreId);
      if (!existing) return;
      existing.refreshController.abort();
      this.#hosts.delete(delta.coreId);
      this.#rebuildSharedCores(signal);
      this.#publish("snapshot");
      return;
    }

    if (delta.origin === "snapshot" || delta.origin === "missed") {
      this.#applySharedSnapshot(delta, signal);
      return;
    }

    const host = this.#hosts.get(delta.coreId);
    if (!host || delta.generation !== host.generation) return;
    if (delta.eventType && IGNORED_EVENTS.has(delta.eventType)) return;
    const address = delta.changedAddress;
    if (!address) return;
    host.seq = Math.max(host.seq, delta.seq);

    if (delta.eventType === "removed") {
      host.deletedSeq.set(address, delta.seq);
      host.dirty.delete(address);
      if (host.terminals.delete(address)) {
        this.#rebuildSharedCores(signal);
        this.#publish("event");
      }
      return;
    }

    if (delta.eventType === "created") {
      const tombstone = host.deletedSeq.get(address);
      if (tombstone !== undefined && tombstone >= delta.seq) return;
      const raw = delta.terminals.get(address);
      const parsed = raw ? parseRawTerminal(raw) : undefined;
      if (parsed) {
        host.terminals.set(address, { terminal: parsed, seq: delta.seq });
        this.#rebuildSharedCores(signal);
        this.#publish("event");
        return;
      }
      host.dirty.set(address, { generation: host.generation, seq: delta.seq });
      void this.#drainDirty(projection, host, signal);
      return;
    }

    if (delta.eventType === "title" && this.#projected) {
      if (this.#applyIncrementalTitle(host, address, delta)) return;
    }

    if (delta.eventType && DIRECT_DELTA_EVENTS.has(delta.eventType)) {
      const raw = delta.terminals.get(address);
      const parsed = raw ? parseRawTerminal(raw) : undefined;
      if (parsed) {
        const existing = host.terminals.get(address);
        host.terminals.set(address, {
          terminal: mergeTerminalFacts(existing?.terminal, parsed),
          seq: delta.seq,
        });
        this.#rebuildSharedCores(signal);
        this.#publish("event");
        return;
      }
    }

    // status / turn / keep / lost, etc.: lazily backfill terminal.get via the shared session (to fill status_ms and similar fields).
    host.dirty.set(address, { generation: host.generation, seq: delta.seq });
    void this.#drainDirty(projection, host, signal);
  }

  #applySharedSnapshot(delta: EnvironmentTerminalDelta, signal: AbortSignal): void {
    let host = this.#hosts.get(delta.coreId);

    if (!host || host.generation !== delta.generation || delta.origin === "missed") {
      host?.refreshController.abort();
      host = {
        localCoreId: delta.coreId,
        localCoreName: delta.coreName,
        generation: delta.generation,
        seq: delta.seq,
        terminals: new Map(),
        deletedSeq: new Map(),
        machines: delta.machines ? [...delta.machines] : [],
        dirty: new Map(),
        refreshing: false,
        refreshController: new AbortController(),
      };
      for (const [address, raw] of delta.terminals) {
        const parsed = parseRawTerminal(raw);
        if (parsed) host.terminals.set(address, { terminal: parsed, seq: delta.seq });
      }
      this.#hosts.set(delta.coreId, host);
    } else {
      host.localCoreName = delta.coreName;
      host.seq = Math.max(host.seq, delta.seq);
      if (delta.machines) host.machines = [...delta.machines];
      for (const [address, raw] of delta.terminals) {
        const tombstone = host.deletedSeq.get(address);
        if (tombstone !== undefined && tombstone > delta.seq) continue;
        const existing = host.terminals.get(address);
        if (existing && existing.seq > delta.seq) continue;
        const parsed = parseRawTerminal(raw);
        if (!parsed) continue;
        host.terminals.set(address, {
          terminal: mergeTerminalFacts(existing?.terminal, parsed),
          seq: existing?.seq ?? delta.seq,
        });
      }
    }

    this.#rebuildSharedCores(signal);
    this.#publish(delta.origin);
  }

  async #drainDirty(
    projection: EnvironmentProjection,
    host: SharedHostCore,
    signal: AbortSignal,
  ): Promise<void> {
    if (host.refreshing) return;
    host.refreshing = true;
    const localSignal = AbortSignal.any([signal, host.refreshController.signal]);
    try {
      for (let next = host.dirty.entries().next(); !next.done; next = host.dirty.entries().next()) {
        if (localSignal.aborted || this.#hosts.get(host.localCoreId) !== host) return;
        const [address, ticket] = next.value;
        host.dirty.delete(address);
        if (ticket.generation !== host.generation) continue;
        let raw: unknown;
        try {
          raw = await projection.readTerminal(host.localCoreId, address, localSignal);
        } catch {
          // A single-terminal backfill failure must never kill the shared event subscription; keep the current projection and wait for the next event or resync.
          continue;
        }
        if (
          localSignal.aborted ||
          this.#hosts.get(host.localCoreId) !== host ||
          host.generation !== ticket.generation
        ) {
          continue;
        }
        // Tombstone and concurrent sequence checks: prevent late terminal.get replies from resurrecting deleted terminals or overwriting newer events.
        const tombstone = host.deletedSeq.get(address);
        if (tombstone !== undefined && tombstone > ticket.seq) continue;
        const existing = host.terminals.get(address);
        if (existing && existing.seq > ticket.seq) continue;

        if (raw === undefined) {
          if (host.terminals.delete(address)) {
            this.#rebuildSharedCores(signal);
            this.#publish("event");
          }
          continue;
        }
        const parsed = coreTerminalSchema.safeParse(raw);
        if (!parsed.success) continue;
        host.terminals.set(address, {
          terminal: { ...parsed.data, address },
          seq: existing?.seq ?? ticket.seq,
        });
        this.#rebuildSharedCores(signal);
        this.#publish("event");
      }
    } finally {
      host.refreshing = false;
      if (
        host.dirty.size > 0 &&
        !localSignal.aborted &&
        this.#hosts.get(host.localCoreId) === host
      ) {
        void this.#drainDirty(projection, host, signal);
      }
    }
  }

  #rebuildSharedCores(signal: AbortSignal): void {
    rebuildSharedCores(this.#rebuildHost, signal);
  }

  get #rebuildHost(): RebuildHost {
    return {
      hosts: this.#hosts,
      cores: this.#cores,
      placements: this.#placements,
      ensurePlacementWatcher: (key, coreId, signal) =>
        this.#ensurePlacementWatcher(key, coreId, signal),
    };
  }

  #ensurePlacementWatcher(
    key: string,
    coreId: string,
    signal: AbortSignal,
  ): ReadonlySet<string> | undefined {
    if (!this.#watchPlacements) return undefined;
    const existing = this.#placements.get(key);
    if (existing) return existing.placed;
    const controller = new AbortController();
    const watcher: PlacementWatcher = { controller, placed: new Set() };
    this.#placements.set(key, watcher);
    const localSignal = AbortSignal.any([signal, controller.signal]);
    const watchPlacements = this.#watchPlacements;
    void (async () => {
      try {
        const session = await this.#coreSessions.find(coreId, localSignal);
        if (!session || localSignal.aborted || this.#placements.get(key) !== watcher) return;
        for await (const next of watchPlacements(session, localSignal)) {
          if (localSignal.aborted || this.#placements.get(key) !== watcher) return;
          watcher.placed = next;
          const core = this.#cores.get(key);
          if (core) {
            core.placed = next;
            // Layout pane placement changes only update detached display and are not new agent state events.
            this.#publish("snapshot");
          }
        }
      } catch {
        // Stopping the placement watcher does not affect terminal fact projection.
      }
    })();
    return watcher.placed;
  }

  #applyIncrementalTitle(
    host: SharedHostCore,
    address: string,
    delta: EnvironmentTerminalDelta,
  ): boolean {
    const result = applyIncrementalTitle(
      {
        projected: this.#projected,
        cores: this.#cores,
        entryIndex: this.#entryIndex,
        fallbackIndex: this.#fallbackIndex,
      },
      host,
      address,
      delta,
    );
    if (!result) return false;
    if (result.changed) {
      this.#projected = result.projected;
      for (const listener of this.#listeners) listener();
    }
    return result.handled;
  }

  #publish(origin: InboxProjectionOrigin) {
    const cores: CoreTerminals[] = [];
    for (const { coreId, coreName, machine, placed, terminals } of this.#cores.values()) {
      cores.push({
        coreId,
        coreName,
        terminals: terminals.values(),
        ...(machine && { machine }),
        ...(placed && { placed }),
      });
    }
    this.#projected = cores.length ? projectInbox(this.#environmentId, cores, origin) : undefined;
    this.#entryIndex.clear();
    this.#fallbackIndex.clear();
    if (this.#projected) {
      const { entries, fallback } = this.#projected.inbox;
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (entry) {
          this.#entryIndex.set(inboxItemKey(entry.reference.coreId, entry.reference.address), i);
        }
      }
      if (fallback) {
        for (let i = 0; i < fallback.length; i += 1) {
          const item = fallback[i];
          if (item) {
            this.#fallbackIndex.set(inboxItemKey(item.reference.coreId, item.reference.address), i);
          }
        }
      }
    }
    for (const listener of this.#listeners) listener();
  }
}
