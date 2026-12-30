import { createFileRoute, isRedirect } from "@tanstack/react-router";

import {
  accountEnvironmentsQuery,
  requireAccount,
  withAccountSession,
} from "../features/account/account-session.ts";
import { AccountLoadError } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { ComputersHome } from "../features/computers/computers-home.tsx";
import { explainerSearchSchema } from "../features/explainers/explainer-links.ts";
import { restoreLastLocation } from "../features/shell/restore-location.ts";
import { workspaceBrowserSearchSchema } from "../features/workspaces/workspaces-links.ts";

// My computers, Workspaces, Explainers, and Desktop Web surfaces (`/`).
// Hosted Web redirects to sign-in when unauthenticated; embedded Desktop Web surfaces request native sign-in via the bridge.
export const Route = createFileRoute("/_shell/")({
  validateSearch: workspaceBrowserSearchSchema.extend(explainerSearchSchema.shape),
  beforeLoad: async ({ context, location, preload, search }) => {
    const service = selectedService(search, context.desktopHost);
    await requireAccount({
      queryClient: context.queryClient,
      service,
      location,
      desktopHost: context.desktopHost,
    });
    const { service: _service, ...page } = search;
    const bare = Object.values(page).every((value) => value === undefined);
    if (service && bare && !context.desktopHost && !preload)
      await restoreLastLocation(context.queryClient, service);
  },
  loaderDeps: ({ search }) => ({
    service: search.service,
    workspaces: search.workspaces,
    explainers: search.explainers,
  }),
  loader: ({ context: { queryClient, desktopHost }, deps, location, navigate, preload }) => {
    // A tab of Desktop loads what it shows itself: a Bot on this computer never waits for the Service.
    if (desktopHost) return;
    const service = selectedService(deps);
    if (!service || deps.workspaces || deps.explainers) return;
    // Not awaited: the shell and the page show at once, and only the rows wait for the list.
    void withAccountSession({ queryClient, service, location }, () =>
      queryClient.ensureQueryData(accountEnvironmentsQuery(service)),
    ).catch((error: unknown) => {
      // Any other failure is in the query, and the page shows it.
      if (isRedirect(error) && !preload) void navigate(error.options);
    });
  },
  errorComponent: AccountLoadError,
  component: ComputersHome,
});
