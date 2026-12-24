import type { EnvironmentProjectionStoreState } from "@sigo/environment/client";
import { computerSpaces, type ComputerSpace } from "@sigo/layout/client";
import { spaceOfTerminal, type LayoutSpace } from "@sigo/layout/contract";
import type { TerminalDirectory } from "@sigo/terminals/contract";

import type { EnvironmentClient } from "./environment-api.ts";
import { useComputerLayouts, type ComputerLayouts } from "./layout-watch.ts";

const NO_CORES: TerminalDirectory["cores"] = [];

export interface ComputerPlaces {
  readonly cores: TerminalDirectory["cores"];
  /** Undefined until the first layout arrives or is read from the offline snapshot. */
  readonly layouts: ComputerLayouts | undefined;
  readonly spaces: readonly ComputerSpace[];
}

/** Whether this browser reads the computer now, and does not only show what it saw last. */
export function isComputerLive(state: EnvironmentProjectionStoreState): boolean {
  return (
    state.status === "ready" && !state.streamDisconnected && state.offlineSnapshotAt === undefined
  );
}

/** Cores and Spaces of a computer, live or as last seen. Its layouts are followed by the sidebar. */
export function useComputerPlaces(
  client: EnvironmentClient,
  directory: TerminalDirectory | undefined,
): ComputerPlaces {
  const cores = directory?.cores ?? NO_CORES;
  const layouts = useComputerLayouts(
    client,
    cores.map(({ coreId }) => coreId),
  );
  return {
    cores,
    layouts,
    spaces: computerSpaces(
      cores,
      cores.map(({ coreId }) => layouts?.[coreId]),
    ),
  };
}

export interface SpaceAddress {
  readonly coreId: string;
  readonly spaceId: string;
}

export function layoutSpace(
  { layouts }: ComputerPlaces,
  { coreId, spaceId }: SpaceAddress,
): LayoutSpace | undefined {
  return layouts?.[coreId]?.value?.spaces.find(({ id }) => id === spaceId);
}

/** The Space that shows this terminal. */
export function spaceWithTerminal(
  { layouts }: ComputerPlaces,
  { coreId, terminalId }: { readonly coreId: string; readonly terminalId: string },
): SpaceAddress | undefined {
  const found = spaceOfTerminal(layouts?.[coreId]?.value, terminalId);
  return found && { coreId, spaceId: found.spaceId };
}
