import { readWebHandoff } from "@sigo/accounts/contract";
import { createFileRoute, redirect } from "@tanstack/react-router";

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
import { OfflineComputerSettings } from "../features/settings/desktop-computer-status.tsx";
import { workspaceBrowserSearchSchema } from "../features/workspaces/workspaces-links.ts";

// My computers: hosted Web redirects to sign-in when unauthenticated. With a local Environment connection (Desktop or local browser), this page is skipped and opens the local workbench directly;
// after signing in from a local browser, flow also lands back here to redeem the sign-in handoff first.
export const Route = createFileRoute("/")({
  validateSearch: workspaceBrowserSearchSchema.extend(explainerSearchSchema.shape),
  beforeLoad: async ({ context, location, search }) => {
    // Desktop keeps its Host bridge on the offline shell even without a valid local Environment mark.
    if (
      !context.local?.environmentId &&
      context.host?.computerService &&
      search.settings === "general"
    )
      return;
    if (context.local && !search.workspaces) {
      if (!context.local.environmentId) throw new Error("Missing local environment id.");
      // Local workbench sign-in returns here (`#handoff=`): redeem the session before redirecting.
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
        search: {
          ...(search.settings && { settings: search.settings }),
          ...(search.explainers && { explainers: search.explainers }),
          ...(search.followUp && { followUp: search.followUp }),
        },
        replace: true,
      });
    }
    const service = selectedService(search, context.desktopHost);
    await requireAccount({
      queryClient: context.queryClient,
      service,
      location,
      desktopHost: context.desktopHost,
    });
  },
  loaderDeps: ({ search }) => ({
    service: search.service,
    settings: search.settings,
    workspaces: search.workspaces,
    explainers: search.explainers,
  }),
  loader: async ({ context: { queryClient, host, desktopHost, local }, deps, location }) => {
    if (!local?.environmentId && host?.computerService && deps.settings === "general") return;
    const service = selectedService(deps, desktopHost);
    if (
      !service ||
      deps.workspaces ||
      deps.explainers ||
      (desktopHost && (deps.settings === "tokens" || deps.settings === "appearance"))
    )
      return;
    if (desktopHost) {
      const session = await queryClient.ensureQueryData(accountSessionQuery(service, desktopHost));
      if (!session) return;
    }
    await withAccountSession({ queryClient, service, location, desktopHost }, () =>
      queryClient.ensureQueryData(accountEnvironmentsQuery(service, desktopHost)),
    );
  },
  errorComponent: AccountLoadError,
  component: Home,
});

function Home() {
  const { host, local } = Route.useRouteContext();
  const settings = Route.useSearch({ select: (search) => search.settings });
  return !local?.environmentId && host?.computerService && settings === "general" ? (
    <OfflineComputerSettings />
  ) : (
    <ComputersHome />
  );
}
