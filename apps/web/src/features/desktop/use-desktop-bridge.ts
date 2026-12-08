import { useRouteContext } from "@tanstack/react-router";

import type { DesktopWorkbench } from "./desktop-workbench.ts";

/**
 * Desktop bridge: read from router context, returning undefined in browser shells. Pages like settings and
 * devices use this instead of the removed module-level `desktopWorkbench` constant so the shell is driven
 * by the route rather than reading `window` at module load time.
 */
export function useDesktopBridge(): DesktopWorkbench | undefined {
  return useRouteContext({ strict: false, select: (context) => context.host });
}
