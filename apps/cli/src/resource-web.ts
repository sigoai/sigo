import { LOCAL_OWNER_FRAGMENT_PARAM } from "@sigo/access/contract";
import { AccountApi } from "@sigo/accounts/client";
import { officialWebOriginForService } from "@sigo/accounts/contract";
import { readRelayOrigin } from "@sigo/relay/contract";
import { workspaceBrowserSearch, type WorkspaceBrowserResource } from "@sigo/workspaces/contract";

import { accountService } from "./account-session.ts";
import { launchBrowser } from "./browser-launcher.ts";
import type { CliContext } from "./context.ts";
import { readLocalWorkbenchUrl } from "./local.ts";
import { CliFailure } from "./output.ts";

export type WebFlags = { web: boolean };

async function serviceWebOrigin(service: URL): Promise<URL | undefined> {
  const official = officialWebOriginForService(service.origin);
  if (official) return new URL(official);
  const api = new AccountApi(service, {
    bearer: () => undefined,
    redirect: "error",
    timeoutMs: 5000,
  });
  const probe = await api.probe();
  if (!probe.ok || !probe.metadata.web) return;
  const web = probe.metadata.web;
  const parsed = readRelayOrigin(web);
  return parsed?.origin === web ? parsed : undefined;
}

interface ResourceWebTarget {
  readonly path: string;
  readonly search?: Record<string, string> | undefined;
  readonly service?: URL | undefined;
  readonly localOwner?: boolean | undefined;
}

export async function openResourceWeb(
  context: CliContext,
  { path, search, service, localOwner = false }: ResourceWebTarget,
): Promise<void> {
  const handoff = localOwner ? await readLocalWorkbenchUrl(context.stateDirectory) : undefined;
  let origin = handoff?.origin;
  if (!origin && service) origin = (await serviceWebOrigin(service))?.origin;
  if (!origin) {
    origin = await readLocalWorkbenchUrl(context.stateDirectory, { owner: false })
      .then(({ origin }) => origin)
      .catch(() => {
        throw new CliFailure(
          "failed",
          "No trusted Web origin is available for the resource.",
          "Check the Service configuration or start the local Computer service.",
        );
      });
  }

  const url = new URL(origin);
  url.pathname = path;
  for (const [key, value] of Object.entries(search ?? {})) url.searchParams.set(key, value);
  if (!localOwner && service) url.searchParams.set("service", service.origin);

  const launch = new URL(url);
  if (handoff) {
    const token = handoff.searchParams.get("token");
    if (token)
      launch.hash = new URLSearchParams({ [LOCAL_OWNER_FRAGMENT_PARAM]: token }).toString();
  }
  if (!(await launchBrowser(launch.href)))
    throw new CliFailure(
      "failed",
      "Could not start a browser.",
      "Open this address in your browser: " + url.href,
    );
  await context.output.result({ type: "web_open", url: url.href }, url.href);
}

export function openWorkspaceWeb(
  context: CliContext,
  workspaceId: string,
  resource?: WorkspaceBrowserResource,
): Promise<void> {
  return openResourceWeb(context, {
    path: "/",
    search: workspaceBrowserSearch(workspaceId, resource),
    service: accountService(),
  });
}
