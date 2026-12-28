import { useSuspenseQuery } from "@tanstack/react-query";
import type { z } from "zod";

import { accountSessionQuery } from "../account/account-session.ts";
import { MissingService } from "../account/account-states.tsx";
import { selectedService } from "../account/service-choice.ts";
import { DesktopHostSurface } from "../desktop-host/desktop-web-tab-pool.tsx";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import type { explainerSearchSchema } from "../explainers/explainer-links.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import {
  linkedWorkspaceResource,
  type workspaceBrowserSearchSchema,
} from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { MyComputersPage } from "./my-computers-page.tsx";

// Page for the `/` and `/computers` routes: My computers, Workspaces or Explainers inside the Web shell (Desktop renders DesktopHostSurface with zero Web chrome).

type HomeSearch = z.infer<typeof workspaceBrowserSearchSchema> &
  z.infer<typeof explainerSearchSchema> & { readonly service?: string | undefined };

export function ComputersHome({ search }: { search: HomeSearch }) {
  const desktopHost = useDesktopHost();
  const service = selectedService(search, desktopHost);
  if (!service) return <MissingService />;
  return <AccountHome service={service} search={search} />;
}

function AccountHome({ service, search }: { service: URL; search: HomeSearch }) {
  const desktopHost = useDesktopHost();
  const session = useSuspenseQuery(accountSessionQuery(service, desktopHost)).data;
  if (desktopHost) {
    const initialRoute =
      typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "/";
    return (
      <DesktopHostSurface
        desktopHost={desktopHost}
        service={service}
        account={session && { name: session.user.name }}
        initialRoute={initialRoute}
      />
    );
  }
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
      <MyComputersPage service={service} name={session.user.name} />
    </div>
  );
}
