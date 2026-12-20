import { createContext, use } from "react";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost, useDesktopHostSnapshot } from "../desktop-host/use-desktop-host.ts";
import { EnvironmentContext } from "../environment/environment-context.ts";
import { readAccountBearerToken } from "./account-api.ts";
import { useBrowserAccountSession } from "./account-session.ts";

// Account API transport shared by Workspaces, Explainers, and Personal access token management:
// the browser sends its own Account Bearer, while Desktop Web surfaces use the short-lived bridged Account JWT.

/** Authenticated fetch for the signed-in Account on one Service. */
export interface AccountTransport {
  /** Account Service origin. */
  readonly origin: string;
  readonly fetch: (request: Request) => Promise<Response>;
}

/**
 * Account sign-in on the active Service: `pending` while it is still being read.
 */
export type AccountSignIn =
  | { kind: "signed_out" }
  | { kind: "pending" }
  | { kind: "signed_in"; credential?: "personal_access_token" | undefined };

export const BrowserAccountServiceContext = createContext<URL | undefined>(undefined);

export function useAccountScope(): { host: boolean; service: URL | undefined } {
  const workbench = use(EnvironmentContext);
  const service = use(BrowserAccountServiceContext);
  return workbench ?? { host: false, service };
}

export function useAccountSignIn(): AccountSignIn {
  const { service } = useAccountScope();
  const desktopHost = useDesktopHost();
  const desktopHostSnapshot = useDesktopHostSnapshot(desktopHost);
  const browserSession = useBrowserAccountSession(desktopHost ? undefined : service);
  if (!service) return { kind: "signed_out" };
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
  { service }: ReturnType<typeof useAccountScope>,
  desktopHost: DesktopHost | undefined,
): AccountTransport | undefined {
  if (!service) return undefined;
  const origin = service.origin;
  if (desktopHost) return { origin, fetch: desktopHost.authenticatedFetch(service) };
  const token = readAccountBearerToken(service);
  return token ? { origin, fetch: browserBearerFetch(token) } : undefined;
}

/** Transport for the signed-in Account on the active Service, or undefined while signed out or still loading. */
export function useAccountTransport(): AccountTransport | undefined {
  const scope = useAccountScope();
  const desktopHost = useDesktopHost();
  const signIn = useAccountSignIn();
  return signIn.kind === "signed_in" ? resolveTransport(scope, desktopHost) : undefined;
}
