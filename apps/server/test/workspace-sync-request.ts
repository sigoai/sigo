import {
  WORKSPACE_RECOVERY_HEADER,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
} from "@sigo/workspaces/contract";

import type { ServiceRequest } from "./service.ts";

/** Raw oRPC request for a newly created Workspace on its original binding. */
export function initialWorkspaceSyncRequest(
  headers: Record<string, string>,
  input: object,
): ServiceRequest {
  const recoveryGeneration = 1;
  return {
    method: "POST",
    headers: {
      ...headers,
      "Content-Type": "application/json",
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
      [WORKSPACE_RECOVERY_HEADER]: String(recoveryGeneration),
    },
    body: JSON.stringify({ json: { ...input, recoveryGeneration } }),
  };
}
