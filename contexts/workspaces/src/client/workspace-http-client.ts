import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { SyncUpgradeRequiredError } from "@sigo/sync-client";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  workspaceSyncRpcBasePath,
  workspaceUpgradeRequiredSchema,
  type WorkspaceSyncContract,
} from "../sync-contract.ts";

const MAX_REFUSAL_LENGTH = 256;

/** Reads the Service's refusal of this contract version from a raw socket frame or `426` body. */
export function parseUpgradeRequired(text: string): SyncUpgradeRequiredError | undefined {
  // Snapshot frames are large and the refusal is tiny, so never parse a big frame twice.
  if (text.length > MAX_REFUSAL_LENGTH) return undefined;
  try {
    const parsed = workspaceUpgradeRequiredSchema.safeParse(JSON.parse(text));
    return parsed.success ? new SyncUpgradeRequiredError(parsed.data.requiredVersion) : undefined;
  } catch {
    // Not JSON: an ordinary frame or a proxy's own response.
    return undefined;
  }
}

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
      headers: async () => ({
        Authorization: `Bearer ${await options.getToken()}`,
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      }),
      fetch: async (request, init) => {
        const response = await fetchImpl(request, { ...init, redirect: "error" });
        if (response.status !== 426) return response;
        throw parseUpgradeRequired(await response.text()) ?? new SyncUpgradeRequiredError();
      },
    }),
  );
}
