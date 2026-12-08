import { readWebHandoff } from "@sigo/accounts/contract";
import { createFileRoute, redirect } from "@tanstack/react-router";

import {
  accountEnvironmentsQuery,
  requireAccount,
  withAccountSession,
} from "../features/account/account-session.ts";
import { AccountLoadError } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { ComputersHome } from "../features/computers/computers-home.tsx";

// My computers: hosted Web redirects to sign-in when unauthenticated. With a local Environment connection (Desktop or local browser), this page is skipped and opens the local workbench directly;
// after signing in from a local browser, flow also lands back here to redeem the sign-in handoff first.
export const Route = createFileRoute("/")({
  beforeLoad: async ({ context, location, search }) => {
    if (context.local) {
      if (!context.local.environmentId) throw new Error("Missing local environment id.");
      // Local workbench sign-in returns here (`#handoff=`): redeem the session first, then let the guard redirect to the pre-login route.
      if (readWebHandoff(location.hash))
        await requireAccount({
          queryClient: context.queryClient,
          service: selectedService(search),
          location,
        });
      // Preserve only the Settings modal (`/?settings=...` is the stable URL for opening local Settings); drop other search params.
      throw redirect({
        to: "/computers/$environmentId",
        params: { environmentId: context.local.environmentId },
        search: search.settings ? { settings: search.settings } : {},
        replace: true,
      });
    }
    const service = selectedService(search);
    await requireAccount({ queryClient: context.queryClient, service, location });
  },
  loaderDeps: ({ search }) => ({ service: search.service }),
  loader: async ({ context: { queryClient }, deps, location }) => {
    const service = selectedService(deps);
    if (!service) return;
    await withAccountSession({ queryClient, service, location }, () =>
      queryClient.ensureQueryData(accountEnvironmentsQuery(service)),
    );
  },
  errorComponent: AccountLoadError,
  component: ComputersHome,
});
