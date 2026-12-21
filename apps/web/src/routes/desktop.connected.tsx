import {
  DESKTOP_SIGN_IN_REQUEST_PARAM,
  desktopSignInRequestIdSchema,
} from "@sigo/accounts/contract";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { AccountLoadError } from "../features/account/account-states.tsx";
import { resolveDesktopConnectedRoute } from "../features/account/desktop-connected-handoff.ts";
import { DesktopConnectedPage } from "../features/account/desktop-connected-page.tsx";
import { DesktopSignInRequestPage } from "../features/account/desktop-sign-in-request-page.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { enforceShell } from "../features/environment/shell-guard.ts";

// Post-sign-in browser landing page for Desktop sign-in (`WebDesktopConnected` board, decision 0104).
// Browser-only: redirects Desktop renderer to local workbench settings.
export const Route = createFileRoute("/desktop/connected")({
  validateSearch: z.object({
    [DESKTOP_SIGN_IN_REQUEST_PARAM]: desktopSignInRequestIdSchema.optional().catch(undefined),
  }),
  beforeLoad: ({ context }) => {
    enforceShell(context);
  },
  loaderDeps: ({ search }) => ({ service: search.service, requestId: search.desktop_request }),
  loader: async ({ context: { queryClient }, deps, location, preload }) => {
    if (preload || deps.requestId) return { kind: "missingService" as const };
    return resolveDesktopConnectedRoute({
      queryClient,
      service: selectedService(deps),
      location,
    });
  },
  errorComponent: AccountLoadError,
  component: function DesktopConnectedRoute() {
    const search = Route.useSearch();
    return search.desktop_request ? (
      <DesktopSignInRequestPage
        service={selectedService(search)}
        requestId={search.desktop_request}
      />
    ) : (
      <DesktopConnectedPage />
    );
  },
});
