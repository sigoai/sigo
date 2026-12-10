import { createFileRoute } from "@tanstack/react-router";

import { AccountLoadError } from "../features/account/account-states.tsx";
import { resolveDesktopConnectedRoute } from "../features/account/desktop-connected-handoff.ts";
import { DesktopConnectedPage } from "../features/account/desktop-connected-page.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { enforceShell } from "../features/environment/shell-guard.ts";

// Post-sign-in browser landing page for Desktop sign-in (`WebDesktopConnected` board, decision 0104).
// Browser-only: redirects Desktop renderer to local workbench settings.
export const Route = createFileRoute("/desktop/connected")({
  beforeLoad: ({ context }) => {
    enforceShell(context);
  },
  loaderDeps: ({ search }) => ({ service: search.service }),
  loader: async ({ context: { queryClient }, deps, location, preload }) => {
    if (preload) return { kind: "missingService" as const };
    return resolveDesktopConnectedRoute({
      queryClient,
      service: selectedService(deps),
      location,
    });
  },
  errorComponent: AccountLoadError,
  component: DesktopConnectedPage,
});
