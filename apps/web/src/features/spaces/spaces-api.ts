import { createSpacesApi, type SpacesApi } from "@sigo/spaces/headless";

import { readAccountBearerToken } from "../account/account-api.ts";
import { useBrowserAccountSession } from "../account/account-session.ts";
import { desktopProxyFetch } from "../desktop/desktop-proxy-fetch.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import { useWorkbench, type Workbench } from "../workbench/workbench-context.ts";

// Space API transport for the Web shell: the browser sends the Account Bearer token itself, while Desktop tunnels the
// request through the main-process proxy so the token never reaches the renderer (ADR-0014).

/** Fetch that adds the browser's Account Bearer token. */
function browserSpacesFetch(token: string): (request: Request) => Promise<Response> {
  return (request) => {
    const headers = new Headers(request.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return fetch(new Request(request, { headers }));
  };
}

function resolveSpacesApi(
  workbench: Workbench,
  bridge: DesktopWorkbench | undefined,
): SpacesApi | undefined {
  const { host, service } = workbench;
  if (!service) return undefined;
  if (host) {
    const cloud = bridge?.cloud;
    return cloud
      ? createSpacesApi({ origin: service.origin, fetch: desktopProxyFetch(cloud) })
      : undefined;
  }
  const token = readAccountBearerToken(service);
  return token
    ? createSpacesApi({ origin: service.origin, fetch: browserSpacesFetch(token) })
    : undefined;
}

/** Space API for the signed-in Account on the workbench Service, or undefined while signed out. */
export function useSpacesApi(): SpacesApi | undefined {
  const workbench = useWorkbench();
  const bridge = useDesktopBridge();
  const desktopAccount = useDesktopAccount();
  const browserService = workbench.host ? undefined : workbench.service;
  const browserSession = useBrowserAccountSession(browserService);
  const signedIn = workbench.host
    ? desktopAccount.data?.kind === "signed_in"
    : Boolean(browserService && browserSession.data);
  return signedIn ? resolveSpacesApi(workbench, bridge) : undefined;
}
