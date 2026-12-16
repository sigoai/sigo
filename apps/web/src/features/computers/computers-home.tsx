import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";

import { AccountHeader } from "../account/account-chrome.tsx";
import { accountSessionQuery } from "../account/account-session.ts";
import { MissingService } from "../account/account-states.tsx";
import { BrowserAccountServiceContext } from "../account/account-transport.ts";
import { selectedService } from "../account/service-choice.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { StandaloneProjectCommandPalette } from "../workspaces/projects/project-command-search.tsx";
import { linkedWorkspaceResource } from "../workspaces/workspaces-links.ts";
import { WorkspacesView } from "../workspaces/workspaces-view.tsx";
import { MyComputersPage } from "./my-computers-page.tsx";

// Page for the `/` route: browser "My computers" (Desktop redirects to the Local workbench in the route guard).

const route = getRouteApi("/");

export function ComputersHome() {
  const service = selectedService(route.useSearch());
  if (!service) return <MissingService />;
  return <SignedInHome service={service} />;
}

function SignedInHome({ service }: { service: URL }) {
  const search = route.useSearch();
  const session = useSuspenseQuery(accountSessionQuery(service)).data;
  // Brief moment right after sign-out where the session is cleared before navigating to the login page.
  if (!session) return null;
  if (search.explainers) {
    return (
      <BrowserAccountServiceContext value={service}>
        <div className="absolute inset-0 flex flex-col text-fg">
          <AccountHeader service={service} name={session.user.name} image={session.user.image} />
          <ExplainersView requested={search.explainers} followUpId={search.followUp} standalone />
        </div>
      </BrowserAccountServiceContext>
    );
  }
  if (search.workspaces) {
    return (
      <main className="absolute inset-0 m-0 flex max-w-none flex-col p-0">
        <BrowserAccountServiceContext value={service}>
          <WorkspacesView
            requested={search.workspaces}
            settings={search.workspaceSettings}
            resource={linkedWorkspaceResource(search)}
            tab={search.tab}
            sharedExplainer={search.sharedExplainer}
            taskLabel={search.taskLabel}
          />
          <StandaloneProjectCommandPalette />
        </BrowserAccountServiceContext>
      </main>
    );
  }
  return (
    <BrowserAccountServiceContext value={service}>
      <MyComputersPage service={service} name={session.user.name} image={session.user.image} />
    </BrowserAccountServiceContext>
  );
}
