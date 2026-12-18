import { useRouteContext } from "@tanstack/react-router";

import type { DesktopWorkbench } from "./host-bridge.ts";

/**
 * Desktop bridge: read from router context, returning undefined in browser shells. Pages like settings and
 * devices use this instead of reading `window` directly so the shell is driven by route context.
 */
export function useDesktopBridge(): DesktopWorkbench | undefined {
  return useRouteContext({ strict: false, select: (context) => context.host });
}
