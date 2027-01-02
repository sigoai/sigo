import { parsePageAddress } from "@sigo/commands";
import { createFileRoute, notFound } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { AccountLoadError, MissingService } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { DesktopHostSurface } from "../features/desktop-host/desktop-web-tab-pool.tsx";
import { useDesktopHost } from "../features/desktop-host/use-desktop-host.ts";
import { SharedPage, pageSearchSchema } from "../features/workspaces/workspace-page.tsx";

// The shared grammar owns the path and query. A single route keeps the Workspace and its
// sync session mounted across the list, details and dialogs.
export const Route = createFileRoute("/_shell/$")({
  validateSearch: pageSearchSchema,
  beforeLoad: async ({ context, search, location }) => {
    const page = parsePageAddress(location.href);
    if (
      !(
        "address" in page ||
        page.kind === "workspaces" ||
        page.kind === "explainers" ||
        page.kind === "explainer"
      )
    )
      throw notFound();
    const service = selectedService(search, context.desktopHost);
    await requireAccount({
      queryClient: context.queryClient,
      service,
      location,
      desktopHost: context.desktopHost,
    });
    return { page };
  },
  errorComponent: AccountLoadError,
  component: SharedRoute,
});

function SharedRoute() {
  const { page } = Route.useRouteContext();
  const desktopHost = useDesktopHost();
  const service = selectedService(Route.useSearch(), desktopHost);
  if (!service) return <MissingService />;
  if (desktopHost) return <DesktopHostSurface desktopHost={desktopHost} service={service} />;
  return <SharedPage page={page} />;
}
