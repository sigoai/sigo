import {
  isWorkspaceReplicaOffline,
  requestWorkspaceReplica,
} from "@sigo/host-daemon/workspace-replica-client";

import type { CliContext } from "./context.ts";
import { credentialReceipt, type StoredAccountCredential } from "./credential-store.ts";
import { CliFailure } from "./output.ts";
import { forgetWorkspaceDefault } from "./workspace-default.ts";

export async function forgetLocalReplica(
  context: CliContext,
  service: URL,
  credential: StoredAccountCredential,
): Promise<void> {
  const scope = {
    service: service.origin,
    accountId: credential.accountId,
    receiptId: credentialReceipt(credential),
  };
  try {
    await forgetWorkspaceDefault(context.stateDirectory, service.origin, credential.accountId);
    const reply = await requestWorkspaceReplica(context.stateDirectory, {
      action: "forget",
      ...scope,
    });
    if (reply.type === "ok") return;
  } catch (error) {
    // The daemon may be stopped. Use the same SQLite transaction and revocation fence.
    if (isWorkspaceReplicaOffline(error)) {
      const { forgetStoppedWorkspaceReplica } = await import("@sigo/host-daemon/workspace-replica");
      forgetStoppedWorkspaceReplica(context.stateDirectory, scope, context.runtime.openBotStore);
      return;
    }
  }
  throw new CliFailure(
    "failed",
    "Could not clear the Workspace replica. Retry logout.",
    "sigo logout",
  );
}
