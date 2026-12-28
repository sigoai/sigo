import { createFileRoute } from "@tanstack/react-router";

import {
  accountEnvironmentsQuery,
  requireAccount,
  withAccountSession,
} from "../features/account/account-session.ts";
import { AccountLoadError } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { ComputersHome } from "../features/computers/computers-home.tsx";
import { explainerSearchSchema } from "../features/explainers/explainer-links.ts";
import { workspaceBrowserSearchSchema } from "../features/workspaces/workspaces-links.ts";

// My computers (`/computers`): where Terminals opens while no computer was opened in it yet.
export const Route = createFileRoute("/_shell/computers/")({
  validateSearch: workspaceBrowserSearchSchema.extend(explainerSearchSchema.shape),
  beforeLoad: async ({ context, location, search }) => {
    await requireAccount({
      queryClient: context.queryClient,
      service: selectedService(search, context.desktopHost),
      location,
      desktopHost: context.desktopHost,
    });
  },
  loaderDeps: ({ search }) => ({ service: search.service }),
  loader: async ({ context: { queryClient, desktopHost }, deps, location }) => {
    const service = selectedService(deps, desktopHost);
    if (!service) return;
    await withAccountSession({ queryClient, service, location, desktopHost }, () =>
      queryClient.ensureQueryData(accountEnvironmentsQuery(service, desktopHost)),
    );
  },
  errorComponent: AccountLoadError,
  component: ComputersPage,
});

function ComputersPage() {
  return <ComputersHome search={Route.useSearch()} list="computers" />;
}
