import { useMediaQuery } from "./use-media-query.ts";

/** Compact viewport breakpoint: <=1000px switches modals between centered Dialog and bottom-anchored Drawer. */
export const COMPACT_VIEWPORT_MAX_WIDTH = 1000;
const COMPACT_VIEWPORT_MEDIA_QUERY = `(max-width: ${COMPACT_VIEWPORT_MAX_WIDTH}px)`;

/** Page- and domain-agnostic <=1000px viewport check. */
export function useIsCompactViewport(): boolean {
  return useMediaQuery(COMPACT_VIEWPORT_MEDIA_QUERY);
}
