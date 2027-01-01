import { type Accessor, computed, effect } from "nsh";
import {
  SigoProjection,
  type SidebarSpacesSliceVm,
  SigoWebSurface,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { spaceRefKey } from "../shell/space-ref.ts";
import { spaceMarks } from "../sidebar/sidebar-places.ts";
import { spaceIcons } from "../sidebar/space-icons.ts";
import type { SpaceIcon } from "../ui/index.ts";
import {
  type PaletteQueryResultVm,
  paletteQueryResultSchema,
  type PaletteResultRowVm,
} from "./palette-types.ts";

const WEB_SEARCH_LIMIT = 8;
/** Recent can hold any page, so before anything is typed the Web surface lists all it may. */
const WEB_RECENT_LIMIT = 50;

/** What the native index finds; null without a projection runtime, as in a fixture. */
export function queryIndex(
  request: Parameters<typeof SigoProjection.queryPalette>[0],
): PaletteQueryResultVm | null {
  try {
    const parsed = paletteQueryResultSchema.safeParse(SigoProjection.queryPalette(request));
    return parsed.success ? parsed.data : null;
  } catch {
    // The fallback projection stands in.
    return null;
  }
}

/** Asks the Web surface for Tasks, Projects, Documents and Explainers. They arrive in the index. */
export function searchWebSurface(input: {
  readonly enabled: Accessor<boolean>;
  readonly query: Accessor<string>;
  readonly webSurface: Accessor<WebSurfaceSnapshot> | undefined;
}): void {
  const ready = computed(() => input.webSurface?.().host.kind === "ready");
  effect(() => {
    if (!input.enabled()) return;
    const words = input.query().trim();
    // Opening the palette alone never starts WebKit.
    if (!words && !ready()) return;
    try {
      void SigoWebSurface.requestPaletteSearch(words, words ? WEB_SEARCH_LIMIT : WEB_RECENT_LIMIT);
    } catch {
      // Non-fatal when Web SPA is not ready; native results remain unblocked.
    }
  });
}

/** The mark of the Space of a row: null for a worktree, undefined when the sidebar has no such Space. */
export function createSpaceIcons(
  open: Accessor<boolean>,
  spaces: Accessor<SidebarSpacesSliceVm | undefined>,
): (row: PaletteResultRowVm) => SpaceIcon | null | undefined {
  const marks = computed(() => {
    const slice = open() ? spaces() : undefined;
    return slice && spaceMarks(slice, spaceIcons());
  });
  return ({ environmentId, coreId, spaceId, targetId }) =>
    marks()?.get(
      spaceRefKey({ environmentId, coreId: coreId ?? "", spaceId: spaceId ?? targetId }),
    );
}
