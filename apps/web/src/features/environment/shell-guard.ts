import { redirect } from "@tanstack/react-router";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";

// Shell guard (ADR-0011 / ADR-0087): some routes belong only to browsers without a native Desktop host
// (`/login`, `/device`). Inside a Desktop Web surface (`host: "desktop"`), redirect to `/` and ask native
// to sign in when needed.

/**
 * Call in `beforeLoad`: throws a redirect (replace, no history entry) when a Desktop Web surface opens
 * a browser-only route; no-op in a standalone browser.
 */
export function enforceShell(
  context: {
    desktopHost?: DesktopHost | undefined;
  },
  options?: { readonly requestSignIn?: boolean | undefined },
): void {
  if (!context.desktopHost) return;
  if (options?.requestSignIn) context.desktopHost.requestNativeSignIn("route_redirect");
  throw redirect({
    to: "/",
    search: {},
    replace: true,
  });
}
