import type { SidebarSpacesSliceVm } from "sigo-native";

import { canFilterComputers, filterName } from "../sidebar/sidebar-filter.ts";
import { computerName } from "../sidebar/spaces-model.ts";
import type { DesktopMenuEntry } from "../ui/index.ts";

/** Kind of the row that repeats a search on every computer; Rust adds it after the results. */
export const SEARCH_ALL_KIND = "search-all";

/** Which computers a search covers. It starts as the filter of the sidebar (ADR-0065). */
export interface PaletteRange {
  readonly label: string;
  /** The one computer that is searched, or `null` for all of them. */
  readonly environmentId: string | null;
  /** Name of the computer the sidebar lists, to go back to; `null` when it lists all. */
  readonly listed: string | null;
}

/** `null` when there is only one computer, so nothing to choose. */
export function paletteRange(
  spaces: SidebarSpacesSliceVm | undefined,
  everywhere: boolean,
): PaletteRange | null {
  if (!spaces || !canFilterComputers(spaces)) return null;
  const { shownEnvironmentId, computers } = spaces;
  const shown = computers.find(({ environmentId }) => environmentId === shownEnvironmentId);
  return {
    label: everywhere ? "All computers" : filterName(spaces),
    environmentId: everywhere ? null : (shownEnvironmentId ?? null),
    listed: shown ? computerName(shown) : null,
  };
}

export function paletteRangeMenu(
  { environmentId, listed }: PaletteRange,
  onEverywhere: (everywhere: boolean) => void,
): readonly DesktopMenuEntry[] {
  return [
    {
      id: "range-listed",
      label: listed ?? "",
      icon: "laptop",
      checked: environmentId !== null,
      onSelect: () => onEverywhere(false),
    },
    {
      id: "range-all",
      label: "All computers",
      icon: "layers",
      checked: environmentId === null,
      onSelect: () => onEverywhere(true),
    },
  ];
}
