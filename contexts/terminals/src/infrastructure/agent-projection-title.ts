import type { EnvironmentTerminalDelta } from "@sigo/environment/server";

import {
  inboxItemKey,
  mergeTerminalFacts,
  parseRawTerminal,
  targetKey,
  type FollowedCore,
  type SharedHostCore,
} from "./agent-projection-types.ts";
import {
  inboxEntryTitle,
  inboxFallbackTitle,
  type CoreTerminal,
  type ProjectedInbox,
} from "./core-inbox.ts";

export interface IncrementalTitleState {
  readonly projected: ProjectedInbox | undefined;
  readonly cores: Map<string, FollowedCore>;
  readonly entryIndex: Map<string, number>;
  readonly fallbackIndex: Map<string, number>;
}

export interface IncrementalTitleResult {
  readonly projected: ProjectedInbox;
  readonly handled: boolean;
  readonly changed: boolean;
}

export function applyIncrementalTitle(
  state: IncrementalTitleState,
  host: SharedHostCore,
  address: string,
  delta: EnvironmentTerminalDelta,
): IncrementalTitleResult | undefined {
  const projected = state.projected;
  if (!projected) return undefined;
  const raw = delta.terminals.get(address);
  const parsed = raw ? parseRawTerminal(raw) : undefined;
  const existing = host.terminals.get(address);
  if (!parsed || !existing) return { changed: false, handled: false, projected };

  const merged = mergeTerminalFacts(existing.terminal, parsed);
  host.terminals.set(address, { terminal: merged, seq: delta.seq });

  let targetCoreId: string;
  let localTerminal: CoreTerminal;
  const slash = address.indexOf("/");
  if (slash < 0) {
    const core = state.cores.get(targetKey({ coreId: host.localCoreId }));
    if (!core) return { changed: false, handled: true, projected };
    core.terminals.set(address, merged);
    targetCoreId = host.localCoreId;
    localTerminal = merged;
  } else {
    const machineName = address.slice(0, slash);
    const stripped = address.slice(slash + 1);
    const machine = host.machines.find((candidate) => candidate.name === machineName);
    if (!machine) return { changed: false, handled: true, projected };
    const core = state.cores.get(
      targetKey({
        coreId: machine.id,
        machine: {
          sourceCoreId: host.localCoreId,
          name: machine.name,
          state: machine.state,
        },
      }),
    );
    if (!core) return { changed: false, handled: true, projected };
    localTerminal = { ...merged, address: stripped };
    core.terminals.set(stripped, localTerminal);
    targetCoreId = machine.id;
  }

  const itemKey = inboxItemKey(targetCoreId, localTerminal.address);
  const { entries, fallback } = projected.inbox;
  if (entries.length > 0) {
    if (localTerminal.status?.title || localTerminal.name)
      return { changed: false, handled: true, projected };
    const index = state.entryIndex.get(itemKey);
    if (index === undefined) return { changed: false, handled: true, projected };
    const currentEntry = entries[index];
    if (!currentEntry) return { changed: false, handled: true, projected };
    const nextTitle = inboxEntryTitle(localTerminal);
    if (nextTitle === currentEntry.title) return { changed: false, handled: true, projected };
    const nextEntries = entries.slice();
    nextEntries[index] = { ...currentEntry, title: nextTitle };
    return {
      handled: true,
      changed: true,
      projected: {
        inbox: { entries: nextEntries, fallback: null },
        origin: "event",
        resolve: (target) => projected.resolve(target),
      },
    };
  }

  if (fallback !== null) {
    if (localTerminal.name) return { changed: false, handled: true, projected };
    const index = state.fallbackIndex.get(itemKey);
    if (index === undefined) return { changed: false, handled: true, projected };
    const currentFallback = fallback[index];
    if (!currentFallback) return { changed: false, handled: true, projected };
    const nextTitle = inboxFallbackTitle(localTerminal);
    if (nextTitle === currentFallback.title) return { changed: false, handled: true, projected };
    const nextFallback = fallback.slice();
    nextFallback[index] = { ...currentFallback, title: nextTitle };
    return {
      handled: true,
      changed: true,
      projected: {
        inbox: { entries, fallback: nextFallback },
        origin: "event",
        resolve: (target) => projected.resolve(target),
      },
    };
  }

  return { changed: false, handled: true, projected };
}
