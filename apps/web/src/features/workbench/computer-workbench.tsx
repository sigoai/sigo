import { getRouteApi } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { DesktopMissingService, MissingService } from "../account/account-states.tsx";
import { selectedService } from "../account/service-choice.ts";
import { registerLocalWindow } from "../environment/local-projection-streams.ts";
import { webAccess } from "../security/access-scopes.ts";
import { SettingsDialog } from "../settings/settings-dialog.tsx";
import { useWindowHistory } from "./use-window-history.ts";
import { WorkbenchContext, workbenchForRoute } from "./workbench-context.ts";
import { WorkbenchOverlaysProvider } from "./workbench-overlays.tsx";
import { WorkbenchPage } from "./workbench-page.tsx";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

const route = getRouteApi("/computers/$environmentId");

/** Computer main areas may mount alternately; window intent and published scene identity span the entire workbench route. */
export function ComputerWorkbench() {
  const context = route.useRouteContext();
  const { environmentId } = route.useParams();
  const search = route.useSearch();
  const localBrowser = !!context.local && !context.host;
  useEffect(() => (localBrowser ? registerLocalWindow() : undefined), [localBrowser]);
  const [stores] = useState(createWorkbenchStores);
  const initial = useWindowHistory(stores);
  const workbench = workbenchForRoute(context, selectedService(search), environmentId);
  const serviceOrigin = workbench?.service?.origin;
  const remote = workbench?.client.target.via === "relay";
  const localEnvironmentId = context.local?.environmentId;
  useEffect(
    () =>
      webAccess.listen((scope) => {
        if (scope.origin !== serviceOrigin) return;
        if (scope.kind === "service" || (remote && scope.environmentId === environmentId))
          stores.reset(localEnvironmentId);
      }),
    [serviceOrigin, remote, environmentId, localEnvironmentId, stores],
  );
  return (
    <WorkbenchStoresProvider stores={stores}>
      {workbench ? (
        <WorkbenchContext value={workbench}>
          <WorkbenchOverlaysProvider>
            <WorkbenchPage initial={initial} search={search} />
            <SettingsDialog />
          </WorkbenchOverlaysProvider>
        </WorkbenchContext>
      ) : context.host ? (
        <DesktopMissingService />
      ) : (
        <MissingService />
      )}
    </WorkbenchStoresProvider>
  );
}
