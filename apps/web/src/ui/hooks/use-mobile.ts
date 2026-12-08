import { useMediaQuery } from "./use-media-query.ts";

const MOBILE_BREAKPOINT = 768;
const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

export function useIsMobile() {
  return useMediaQuery(MOBILE_MEDIA_QUERY);
}
