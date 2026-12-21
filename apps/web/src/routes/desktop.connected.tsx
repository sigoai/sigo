import {
  DESKTOP_SIGN_IN_REQUEST_PARAM,
  desktopSignInRequestIdSchema,
} from "@sigo/accounts/contract";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { AccountLoadError } from "../features/account/account-states.tsx";
import { DesktopSignInRequestPage } from "../features/account/desktop-sign-in-request-page.tsx";
import { DesktopUpdatePage } from "../features/account/desktop-update-page.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { enforceShell } from "../features/environment/shell-guard.ts";

// Browser status for a versioned Desktop request, with upgrade guidance for old bookmarks.
// Browser-only: redirects Desktop renderer to local workbench settings.
export const Route = createFileRoute("/desktop/connected")({
  validateSearch: z.object({
    [DESKTOP_SIGN_IN_REQUEST_PARAM]: desktopSignInRequestIdSchema.optional().catch(undefined),
  }),
  beforeLoad: ({ context }) => {
    enforceShell(context);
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
      <DesktopUpdatePage />
    );
  },
});
