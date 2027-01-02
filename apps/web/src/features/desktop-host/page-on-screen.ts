import { createContext, use, useEffect, useState } from "react";

import { DESKTOP_SURFACE_VISIBILITY_EVENT, isDesktopSurfaceVisible } from "./surface-visibility.ts";

/**
 * Whether the tab that holds a page is in front. A browser page is not in such a tab, so it always is. The address of
 * the window is the one of the tab in front, so only the page there may correct it.
 */
export const TabInFrontContext = createContext(true);

/**
 * Whether a person can see this page now: the document, the native surface that holds it and its own tab are
 * all shown. Layout does not tell, because a tab behind another keeps its size. Ask this before a page says
 * that somebody has seen something.
 */
export function usePageOnScreen(): boolean {
  const isInFront = use(TabInFrontContext);
  const [isShown, setIsShown] = useState(isDesktopSurfaceVisible);
  useEffect(() => {
    const sync = () => setIsShown(isDesktopSurfaceVisible());
    // It may have changed since the first render.
    sync();
    document.addEventListener("visibilitychange", sync);
    document.addEventListener(DESKTOP_SURFACE_VISIBILITY_EVENT, sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      document.removeEventListener(DESKTOP_SURFACE_VISIBILITY_EVENT, sync);
    };
  }, []);
  return isInFront && isShown;
}
