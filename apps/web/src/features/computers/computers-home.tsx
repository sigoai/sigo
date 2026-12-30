import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { Suspense } from "react";

import { accountSessionQuery } from "../account/account-session.ts";
import { MissingService } from "../account/account-states.tsx";
import { selectedService } from "../account/service-choice.ts";
import { DesktopHostAuthPending } from "../desktop-host/desktop-host-auth-pending.tsx";
import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { DesktopHostSurface } from "../desktop-host/desktop-web-tab-pool.tsx";
import { useDesktopHost, useDesktopHostSnapshot } from "../desktop-host/use-desktop-host.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { linkedWorkspaceResource } from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { MyComputersPage } from "./my-computers-page.tsx";
import { MyComputersPending } from "./my-computers-pending.tsx";

// Page for the `/` route: My computers, Workspaces or Explainers inside the Web shell (Desktop renders DesktopHostSurface with zero Web chrome).

const route = getRouteApi("/_shell/");

export function ComputersHome() {
  const desktopHost = useDesktopHost();
  const service = selectedService(route.useSearch(), desktopHost);
  if (!service) return <MissingService />;
  if (desktopHost) return <DesktopHome service={service} desktopHost={desktopHost} />;
  return <SignedInHome service={service} />;
}

/** Only native ends the account here. A Service that does not answer leaves the tabs as they are. */
function DesktopHome({ service, desktopHost }: { service: URL; desktopHost: DesktopHost }) {
  const account = useDesktopHostSnapshot(desktopHost);
  if (account?.status === "signed_out")
    return <DesktopHostAuthPending service={service} desktopHost={desktopHost} />;
  return <DesktopHostSurface desktopHost={desktopHost} service={service} />;
}

function SignedInHome({ service }: { service: URL }) {
  const search = route.useSearch();
  const session = useSuspenseQuery(accountSessionQuery(service)).data;
  if (!session) return null;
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
      <Suspense fallback={<MyComputersPending />}>
        <MyComputersPage service={service} name={session.user.name} />
      </Suspense>
    </div>
  );
}
