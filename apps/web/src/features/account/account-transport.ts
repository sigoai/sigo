import { createContext, use } from "react";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost, useDesktopHostSnapshot } from "../desktop-host/use-desktop-host.ts";
import { desktopProxyFetch } from "../desktop/desktop-proxy-fetch.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { useDesktopAccount } from "../desktop/use-desktop.ts";
import { WorkbenchContext } from "../workbench/workbench-context.ts";
import { readAccountBearerToken } from "./account-api.ts";
import { useBrowserAccountSession } from "./account-session.ts";

// Account API transport shared by the Space API and Personal access token management: the browser sends its own Account
// Bearer, while Desktop tunnels requests through the main-process proxy so the session never reaches the renderer
// (ADR-0014).

/** Authenticated fetch for the signed-in Account on one Service. */
export interface AccountTransport {
  /** Account Service origin. */
  readonly origin: string;
  readonly fetch: (request: Request) => Promise<Response>;
}

/**
 * Account sign-in on the workbench Service: `pending` while it is still being read. A Desktop agent-mode session reports
 * `credential: "personal_access_token"` (it cannot manage tokens).
 */
export type AccountSignIn =
  | { kind: "signed_out" }
  | { kind: "pending" }
  | { kind: "signed_in"; credential?: "personal_access_token" | undefined };

export const BrowserAccountServiceContext = createContext<URL | undefined>(undefined);

export function useAccountScope(): { host: boolean; service: URL | undefined } {
  const workbench = use(WorkbenchContext);
  const service = use(BrowserAccountServiceContext);
  return workbench ?? { host: false, service };
}

export function useAccountSignIn(): AccountSignIn {
  const { host, service } = useAccountScope();
  const desktopHost = useDesktopHost();
  const desktopHostSnapshot = useDesktopHostSnapshot(desktopHost);
  const desktopAccount = useDesktopAccount();
  const browserSession = useBrowserAccountSession(host ? undefined : service);
  if (!service) return { kind: "signed_out" };
  if (host) {
    if (desktopAccount.isPending) return { kind: "pending" };
    const state = desktopAccount.data;
    if (state?.kind !== "signed_in") return { kind: "signed_out" };
    return state.credential
      ? { kind: "signed_in", credential: state.credential }
      : { kind: "signed_in" };
  }
  if (desktopHost) {
    if (desktopHostSnapshot?.status === "authenticated" || browserSession.data) {
      return { kind: "signed_in" };
    }
    if (desktopHostSnapshot?.status === "pending" || browserSession.isPending) {
      return { kind: "pending" };
    }
    return { kind: "signed_out" };
  }
  if (browserSession.isPending) return { kind: "pending" };
  return browserSession.data ? { kind: "signed_in" } : { kind: "signed_out" };
}

/** Fetch that adds the browser's Account Bearer token. */
function browserBearerFetch(token: string): (request: Request) => Promise<Response> {
  return (request) => {
    const headers = new Headers(request.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return fetch(new Request(request, { headers }));
  };
}

function resolveTransport(
  { host, service }: ReturnType<typeof useAccountScope>,
  cloud: DesktopWorkbench["cloud"],
  desktopHost: DesktopHost | undefined,
): AccountTransport | undefined {
  if (!service) return undefined;
  const origin = service.origin;
  if (host) return cloud ? { origin, fetch: desktopProxyFetch(cloud) } : undefined;
  if (desktopHost) return { origin, fetch: desktopHost.authenticatedFetch(service) };
  const token = readAccountBearerToken(service);
  return token ? { origin, fetch: browserBearerFetch(token) } : undefined;
}

/** Transport for the signed-in Account on the workbench Service, or undefined while signed out or still loading. */
export function useAccountTransport(): AccountTransport | undefined {
  const scope = useAccountScope();
  const bridge = useDesktopBridge();
  const desktopHost = useDesktopHost();
  const signIn = useAccountSignIn();
  return signIn.kind === "signed_in"
    ? resolveTransport(scope, bridge?.cloud, desktopHost)
    : undefined;
}
