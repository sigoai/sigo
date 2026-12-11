import { createWorkspacesApi, type WorkspacesApi } from "@sigo/workspaces/headless";

import { useAccountTransport } from "../account/account-transport.ts";

/** Workspace API for the signed-in Account on the workbench Service, or undefined while signed out. */
export function useWorkspacesApi(): WorkspacesApi | undefined {
  const transport = useAccountTransport();
  return transport && createWorkspacesApi(transport);
}
