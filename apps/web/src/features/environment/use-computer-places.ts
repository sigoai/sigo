import type { EnvironmentProjectionStoreState } from "@sigo/environment/client";
import type { TerminalDirectory } from "@sigo/terminals/contract";

import type { EnvironmentClient } from "./environment-api.ts";
import { useComputerLayouts, type ComputerLayouts } from "./layout-watch.ts";
import type { SeenSpace, SeenSpaces } from "./seen-spaces.ts";

type Core = TerminalDirectory["cores"][number];
const NO_CORES: readonly Core[] = [];

export interface SpaceAddress {
  readonly coreId: string;
  readonly spaceId: string;
}

export interface PlacedSpace extends SeenSpace {
  readonly coreId: string;
  /** The remote machine it is on. */
  readonly machine: Core["machine"];
  /** Name of its core, where another core has a Space of the same name. */
  readonly core: string | undefined;
}

export interface ComputerPlaces {
  readonly cores: readonly Core[];
  /** Live layouts by core id; undefined while only a snapshot is known. */
  readonly layouts: ComputerLayouts | undefined;
  /** Undefined until the first layouts arrive or are read from the offline snapshot. */
  readonly spaces: readonly PlacedSpace[] | undefined;
  /** This page does not know the shape of what the computer publishes now. */
  readonly unreadable: boolean;
}

/** Whether this browser reads the computer now, and does not only show what it saw last. */
export function isComputerLive(state: EnvironmentProjectionStoreState): boolean {
  return (
    state.status === "ready" && !state.streamDisconnected && state.offlineSnapshotAt === undefined
  );
}

export function placeSpaces(cores: readonly Core[], seen: SeenSpaces): PlacedSpace[] {
  // One core can be listed twice, when it was found through two sockets.
  const unique = [...new Map(cores.toReversed().map((core) => [core.coreId, core])).values()];
  const coresByName = new Map<string, Set<string>>();
  for (const { coreId } of unique)
    for (const { name } of seen[coreId] ?? [])
      coresByName.set(name, (coresByName.get(name) ?? new Set()).add(coreId));
  return unique.toReversed().flatMap(({ coreId, name: coreName, machine }) =>
    (seen[coreId] ?? []).map((space) => {
      const shared = (coresByName.get(space.name)?.size ?? 0) > 1;
      return Object.assign(
        { coreId, machine, core: !machine && shared ? coreName : undefined },
        space,
      );
    }),
  );
}

/** Cores and Spaces of a computer, live or as last seen. Its layouts are followed by the sidebar. */
export function useComputerPlaces(
  client: EnvironmentClient,
  directory: TerminalDirectory | undefined,
): ComputerPlaces {
  const cores = directory?.cores ?? NO_CORES;
  const followed = useComputerLayouts(
    client,
    cores.map(({ coreId }) => coreId),
  );
  return {
    cores,
    layouts: followed?.layouts,
    spaces: followed && placeSpaces(cores, followed.spaces),
    unreadable: followed?.unreadable === true,
  };
}

export function findSpace(
  { spaces }: ComputerPlaces,
  { coreId, spaceId }: SpaceAddress,
): PlacedSpace | undefined {
  return spaces?.find((space) => space.coreId === coreId && space.spaceId === spaceId);
}

/** The Space that shows this terminal. */
export function spaceWithTerminal(
  { spaces }: ComputerPlaces,
  { coreId, terminalId }: { readonly coreId: string; readonly terminalId: string },
): SpaceAddress | undefined {
  return spaces?.find((space) => space.coreId === coreId && space.terminals.includes(terminalId));
}
