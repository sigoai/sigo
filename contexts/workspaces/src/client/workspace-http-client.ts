import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";

import { workspaceSyncRpcBasePath, type WorkspaceSyncContract } from "../sync-contract.ts";

/** HTTP access to the same Workspace contract used by the receive stream. */
export function createWorkspaceHttpClient(options: {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly getToken: () => string | Promise<string>;
  readonly fetch?: typeof globalThis.fetch | undefined;
}): ContractRouterClient<WorkspaceSyncContract> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  return createORPCClient(
    new RPCLink({
      url: new URL(workspaceSyncRpcBasePath(options.workspaceId), options.serviceOrigin).href,
      headers: async () => ({ Authorization: `Bearer ${await options.getToken()}` }),
      fetch: (request, init) => fetchImpl(request, { ...init, redirect: "error" }),
    }),
  );
}
