import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";

import { AccountHeader } from "../account/account-chrome.tsx";
import { accountSessionQuery } from "../account/account-session.ts";
import { MissingService } from "../account/account-states.tsx";
import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { selectedService } from "../account/service-choice.ts";
import { DesktopHostAuthPending } from "../desktop-host/desktop-host-auth-pending.tsx";
import { DesktopHostSurface } from "../desktop-host/desktop-web-tab-pool.tsx";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { BrowserShell } from "../shell/browser-shell.tsx";
import { linkedWorkspaceResource } from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { MyComputersPage } from "./my-computers-page.tsx";

// Page for the `/` route: browser "My computers" + Group A BrowserShell (Desktop renders DesktopHostSurface with zero Web chrome).

const route = getRouteApi("/");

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
        accountImage={session.user.image}
        initialRoute={initialRoute}
      />
    );
  }
  if (search.explainers) {
    return (
      <BrowserAccountServiceContext value={service}>
        <BrowserShell>
          <div className="workbench-cover text-fg">
            <AccountHeader service={service} name={session.user.name} image={session.user.image} />
            <ExplainersView requested={search.explainers} followUpId={search.followUp} standalone />
          </div>
        </BrowserShell>
      </BrowserAccountServiceContext>
    );
  }
  if (search.workspaces) {
    return (
      <BrowserAccountServiceContext value={service}>
        <BrowserShell>
          <WorkspacesView
            requested={search.workspaces}
            settings={search.workspaceSettings}
            resource={linkedWorkspaceResource(search)}
            tab={search.tab}
            sharedExplainer={search.sharedExplainer}
            taskLabel={search.taskLabel}
            taskStatus={search.taskStatus}
          />
        </BrowserShell>
      </BrowserAccountServiceContext>
    );
  }
  return (
    <BrowserAccountServiceContext value={service}>
      <BrowserShell>
        <div className="workbench-cover overflow-y-auto">
          <MyComputersPage service={service} name={session.user.name} image={session.user.image} />
        </div>
      </BrowserShell>
    </BrowserAccountServiceContext>
  );
}
