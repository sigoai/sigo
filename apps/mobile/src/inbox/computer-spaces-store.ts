import type { LayoutView } from "@sigo/layout/client";
import { createStore } from "@sigo/state";
import type { TerminalDirectory } from "@sigo/terminals/contract";

import type { ComputerState } from "../account/use-computer.ts";

/** What this phone knows of one computer: its terminals, its Spaces, and whether it answers. */
export interface ComputerRead {
  readonly kind: ComputerState["kind"];
  /** What was there last, also while the computer does not answer. */
  readonly directory: TerminalDirectory | undefined;
  /** In the order of the cores in `directory`. */
  readonly layouts: readonly (LayoutView | undefined)[];
  readonly failedCoreIds: ReadonlySet<string>;
  /** The Spaces of a core were never read. */
  readonly loading: boolean;
  /** It was there and stopped answering; `lost` after 30 seconds. */
  readonly trouble: "reconnecting" | "lost" | undefined;
  readonly retry: () => void;
}

/** By the id of the computer. `ComputerFeeds` writes it; the list, the sheet of Spaces and Search read it. */
export const computerSpacesStore = createStore<Readonly<Record<string, ComputerRead>>>(() => ({}), {
  register: true,
});

function same(a: ComputerRead, b: ComputerRead): boolean {
  return (
    a.kind === b.kind &&
    a.directory === b.directory &&
    a.loading === b.loading &&
    a.trouble === b.trouble &&
    a.layouts.length === b.layouts.length &&
    a.layouts.every((layout, at) => layout === b.layouts[at]) &&
    a.failedCoreIds.size === b.failedCoreIds.size &&
    [...a.failedCoreIds].every((id) => b.failedCoreIds.has(id))
  );
}

export function publishComputer(id: string, next: ComputerRead): void {
  const state = computerSpacesStore.getState();
  const previous = state[id];
  if (previous && same(previous, next)) return;
  computerSpacesStore.setState({ ...state, [id]: next }, true);
}

export function forgetComputer(id: string): void {
  const { [id]: gone, ...rest } = computerSpacesStore.getState();
  if (gone) computerSpacesStore.setState(rest, true);
}
