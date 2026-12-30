import { cliSignInReferenceSchema } from "@sigo/accounts/contract";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { AccountLoadError } from "../features/account/account-states.tsx";
import { DesktopSignInRequestPage } from "../features/account/desktop-sign-in-request-page.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { enforceShell } from "../features/environment/shell-guard.ts";

export const Route = createFileRoute("/cli/connected")({
  validateSearch: z.object({ cli_request: cliSignInReferenceSchema.optional().catch(undefined) }),
  beforeLoad: ({ context }) => enforceShell(context),
  errorComponent: AccountLoadError,
  component: function CliConnectedRoute() {
    const search = Route.useSearch();
    return search.cli_request ? (
      <DesktopSignInRequestPage
        cli
        service={selectedService(search)}
        requestId={search.cli_request}
      />
    ) : (
      <p role="alert">Start again with sigo login in your terminal.</p>
    );
  },
});
