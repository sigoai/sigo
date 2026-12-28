import { createFileRoute } from "@tanstack/react-router";

import {
  accountEnvironmentsQuery,
  accountSessionQuery,
  requireAccount,
  withAccountSession,
} from "../features/account/account-session.ts";
import { AccountLoadError } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { ComputersHome } from "../features/computers/computers-home.tsx";
import { explainerSearchSchema } from "../features/explainers/explainer-links.ts";
import { restoreLastLocation } from "../features/shell/restore-location.ts";
import { workspaceBrowserSearchSchema } from "../features/workspaces/workspaces-links.ts";

// Home (`/`): Bots, Workspaces, Explainers, and Desktop Web surfaces.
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
  loader: async ({ context: { queryClient, desktopHost }, deps, location }) => {
    const service = selectedService(deps, desktopHost);
    if (!service || deps.workspaces || deps.explainers) return;
    if (desktopHost) {
      const session = await queryClient.ensureQueryData(accountSessionQuery(service, desktopHost));
      if (!session) return;
    }
    await withAccountSession({ queryClient, service, location, desktopHost }, () =>
      queryClient.ensureQueryData(accountEnvironmentsQuery(service, desktopHost)),
    );
  },
  errorComponent: AccountLoadError,
  component: HomePage,
});

function HomePage() {
  return <ComputersHome search={Route.useSearch()} list="bots" />;
}
