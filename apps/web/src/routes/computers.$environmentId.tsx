import { isRelayId } from "@sigo/relay/contract";
import { createFileRoute, Outlet, redirect, useParams } from "@tanstack/react-router";

import { requireAccount } from "../features/account/account-session.ts";
import { MissingService } from "../features/account/account-states.tsx";
import { BrowserAccountServiceContext } from "../features/account/account-transport.ts";
import { selectedService } from "../features/account/service-choice.ts";
import { ComputerRouteBody } from "../features/computers/computer-surface.tsx";
import { useDesktopHost } from "../features/desktop-host/use-desktop-host.ts";
import {
  EnvironmentContext,
  environmentSessionForRoute,
} from "../features/environment/environment-context.ts";
import { explainerSearchSchema } from "../features/explainers/explainer-links.ts";
import { useWebAccessState } from "../features/security/access-scopes.ts";
import { BrowserShell } from "../features/shell/browser-shell.tsx";
import { workspaceBrowserSearchSchema } from "../features/workspaces/workspaces-links.ts";

/**
 * Group A Computer layout route (`/computers/$environmentId/*`).
 * - When embedded in Desktop (`host: "desktop"`), passes straight through to `<Outlet />` with zero Web chrome.
 * - In browser Web, mounts the Group A BrowserShell + Relay EnvironmentContext for Bots, Settings,
 *   device trust/approval, Workspaces, and Explainers (ADR-0087 §6).
 */
function BrowserComputerLayout() {
  const { environmentId } = Route.useParams();
  const childParams = useParams({ strict: false });
  const search = Route.useSearch();
  const context = Route.useRouteContext();
  const service = selectedService(search, undefined);
  const session = useWebAccessState(() =>
    service ? environmentSessionForRoute(context, service, environmentId) : undefined,
  );
  if (!service || !session) return <MissingService />;

  const activeBot =
    !search.workspaces &&
    !search.explainers &&
    typeof childParams.botId === "string" &&
    childParams.botId.length > 0
      ? { environmentId, botId: childParams.botId }
      : undefined;

  return (
    <BrowserAccountServiceContext value={service}>
      <EnvironmentContext value={session}>
        <BrowserShell activeBot={activeBot}>
          <ComputerRouteBody />
        </BrowserShell>
      </EnvironmentContext>
    </BrowserAccountServiceContext>
  );
}

function ComputerLayoutPage() {
  const desktopHost = useDesktopHost();
  if (desktopHost) return <Outlet />;
  return <BrowserComputerLayout />;
}

export const Route = createFileRoute("/computers/$environmentId")({
  validateSearch: workspaceBrowserSearchSchema.extend(explainerSearchSchema.shape),
  beforeLoad: async ({ context, location, params, search }) => {
    if (!isRelayId(params.environmentId)) throw redirect({ to: "/", search: {}, replace: true });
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
