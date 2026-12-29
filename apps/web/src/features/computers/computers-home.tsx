import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";

import { accountSessionQuery } from "../account/account-session.ts";
import { MissingService } from "../account/account-states.tsx";
import { selectedService } from "../account/service-choice.ts";
import { DesktopHostAuthPending } from "../desktop-host/desktop-host-auth-pending.tsx";
import { DesktopHostSurface } from "../desktop-host/desktop-web-tab-pool.tsx";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { linkedWorkspaceResource } from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { MyComputersPage } from "./my-computers-page.tsx";

// Page for the `/` route: My computers, Workspaces or Explainers inside the Web shell (Desktop renders DesktopHostSurface with zero Web chrome).

const route = getRouteApi("/_shell/");

export function ComputersHome() {
  const desktopHost = useDesktopHost();
  const service = selectedService(route.useSearch(), desktopHost);
  if (!service) return <MissingService />;
  return <SignedInHome service={service} />;
}

function SignedInHome({ service }: { service: URL }) {
  const search = route.useSearch();
  const desktopHost = useDesktopHost();
  const session = useSuspenseQuery(accountSessionQuery(service, desktopHost)).data;
  if (!session) {
    return desktopHost ? (
      <DesktopHostAuthPending service={service} desktopHost={desktopHost} />
    ) : null;
  }
  if (desktopHost) {
    const initialRoute =
      typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "/";
    return (
      <DesktopHostSurface
        desktopHost={desktopHost}
        service={service}
        accountName={session.user.name}
        initialRoute={initialRoute}
      />
    );
  }
  if (search.explainers) {
    return (
      <div className="workbench-cover text-fg">
        <ExplainersView requested={search.explainers} followUpId={search.followUp} standalone />
      </div>
    );
  }
  if (search.workspaces) {
    return (
      <WorkspacesView
        requested={search.workspaces}
        settings={search.workspaceSettings}
        resource={linkedWorkspaceResource(search)}
        tab={search.tab}
        sharedExplainer={search.sharedExplainer}
        taskLabel={search.taskLabel}
        taskStatus={search.taskStatus}
        taskView={search.taskView}
      />
    );
  }
  return (
    <div className="workbench-cover overflow-y-auto">
      <MyComputersPage service={service} name={session.user.name} />
    </div>
  );
}
