import { isRelayId } from "@sigo/relay/contract";
import { createFileRoute, Outlet, redirect, useParams } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { MissingService } from "../features/account/account-states.tsx";
import { selectedService } from "../features/account/service-choice.ts";
import { ComputerRouteBody } from "../features/computers/computer-surface.tsx";
import { BrokenComputerLink } from "../features/computers/place-unavailable.tsx";
import { useDesktopHost } from "../features/desktop-host/use-desktop-host.ts";
import { spaceSearchSchema } from "../features/environment/computer-links.ts";
import { useOptionalEnvironmentContext } from "../features/environment/environment-context.ts";
import { explainerSearchSchema } from "../features/explainers/explainer-links.ts";
import { WebWorkbenchClosedPage } from "../features/web-workbench-closed/web-workbench-closed-page.tsx";
import { atClosedWorkbench } from "../features/web-workbench-closed/web-workbench-closed.ts";
import { workspaceBrowserSearchSchema } from "../features/workspaces/workspaces-links.ts";

/**
 * One computer and what is on it (`/computers/$environmentId/*`). The shell above provides its
 * session; in Desktop (`host: "desktop"`) the child page stands alone.
 */
function ComputerLayoutPage() {
  const desktopHost = useDesktopHost();
  const session = useOptionalEnvironmentContext();
  const { environmentId } = Route.useParams();
  const params = useParams({ strict: false });
  const search = Route.useSearch();
  const covered = Boolean(search.explainers || search.workspaces);
  const closed = atClosedWorkbench(params, search, covered);
  if (desktopHost) return <Outlet />;
  if (!isRelayId(environmentId)) return <BrokenComputerLink />;
  if (closed) return <WebWorkbenchClosedPage />;
  return session ? <ComputerRouteBody /> : <MissingService />;
}

export const Route = createFileRoute("/_shell/computers/$environmentId")({
  validateSearch: workspaceBrowserSearchSchema
    .extend(explainerSearchSchema.shape)
    .extend(spaceSearchSchema.shape),
  beforeLoad: async ({ context, location, params, search }) => {
    if (!isRelayId(params.environmentId)) {
      if (context.desktopHost) throw redirect({ to: "/", search: {}, replace: true });
      // The page says that the link is broken; signing in would not repair it.
      return;
    }
    const service = selectedService(search, context.desktopHost);
    await requireAccount({
      queryClient: context.queryClient,
      service,
      location,
      desktopHost: context.desktopHost,
    });
  },
  component: ComputerLayoutPage,
});
