import { redirect } from "@tanstack/react-router";
// Shell guard (ADR-0011): some routes belong only to browsers without a native shell (Host). Desktop signs in under
// Settings -> "Account & devices" and has no login page; device-code confirmation is browser-only too. Redirect
// desktop to the Local workbench with "Account & devices" open.
//
// | Route                | With Host (Desktop)                                    | Without Host (Browser) |
// | -------------------- | ------------------------------------------------------ | ---------------------- |
// | `/login`, `/device`  | `/computers/<local-environment-id>?settings=account`   | Stay on page           |

import type { DesktopHost } from "../desktop-host/desktop-host.ts";

/**
 * Call in `beforeLoad`: throws a redirect (replace, no history entry) when desktop opens a browser-only route;
 * no-op otherwise. Missing local environment ID on desktop indicates a wiring error and bubbles to the route error state.
 */
export function enforceShell(
  context: {
    host?: unknown;
    desktopHost?: DesktopHost | undefined;
    local?: { environmentId?: string | undefined } | undefined;
  },
  options?: { readonly requestSignIn?: boolean | undefined },
): void {
  if (context.desktopHost) {
    if (options?.requestSignIn) context.desktopHost.requestNativeSignIn("route_redirect");
    throw redirect({
      to: "/",
      search: {},
      replace: true,
    });
  }
  if (!context.host) return;
  const environmentId = context.local?.environmentId;
  if (!environmentId) throw new Error("Missing local environment id.");
  throw redirect({
    to: "/computers/$environmentId",
    params: { environmentId },
    search: { settings: "account" },
    replace: true,
  });
}
