import { createStore } from "@sigo/state";

import type { ComputerFilter } from "../inbox/inbox-view.ts";
import type { PageHeaderMenu } from "../page-header/page-header.ts";
import type { Computer } from "./use-computers.ts";

// Which computers the Spaces tab shows (decision 0202). It is kept for this app session only: after a restart every
// computer is back, so nobody misses a Space because of a choice they forgot.
export const spacesFilterStore = createStore<ComputerFilter>(() => ({ kind: "all" }), {
  register: true,
});

export function selectSpacesFilter(next: ComputerFilter): void {
  spacesFilterStore.setState(next, true);
}

type FilterComputer = Pick<Computer, "id" | "name" | "online">;

/** The chosen computer; undefined while all are shown, there is only one, or the chosen one left the account. */
export function shownComputer<T extends FilterComputer>(
  filter: ComputerFilter,
  computers: readonly T[],
): T | undefined {
  if (filter.kind === "all" || computers.length < 2) return undefined;
  return computers.find(({ id }) => id === filter.id);
}

/** The filter in the bar; there is none while there is nothing to choose. */
export function spacesFilterMenu(
  filter: ComputerFilter,
  computers: readonly FilterComputer[],
): PageHeaderMenu | undefined {
  if (computers.length < 2) return undefined;
  const shown = shownComputer(filter, computers);
  return {
    kind: "menu",
    accessibilityLabel: `Show Spaces of: ${shown?.name ?? "All computers"}`,
    menuTitle: "Show Spaces of",
    title: shown?.name ?? "All computers",
    testID: "spaces-filter",
    actions: [
      {
        title: "All computers",
        checked: !shown,
        onPress: () => selectSpacesFilter({ kind: "all" }),
        testID: "spaces-filter-all",
      },
      ...computers.map(({ id, name, online }) => ({
        title: online ? name : `${name} (Offline)`,
        checked: shown?.id === id,
        onPress: () => selectSpacesFilter({ kind: "computer", id }),
        testID: `spaces-filter-${id}`,
      })),
    ],
  };
}
