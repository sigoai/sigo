import { startWorkspaceReplica } from "@sigo/host-daemon/workspace-replica";

import type { CliContext } from "./context.ts";
import { accountCredentialStore, credentialReceipt } from "./credential-store.ts";

export async function startLocalWorkspaceWorker(
  context: Pick<CliContext, "runtime" | "stateDirectory">,
): Promise<{ stop(): Promise<void> } | undefined> {
  if (!context.runtime.accountKeychain) return;
  return startWorkspaceReplica(context.stateDirectory, {
    ...(context.runtime.openBotStore && { openStore: context.runtime.openBotStore }),
    async readCredential(service) {
      const saved = await (await accountCredentialStore(context, service)).read();
      return (
        saved && {
          bearer: saved.bearer,
          accountId: saved.accountId,
          receiptId: credentialReceipt(saved),
        }
      );
    },
  });
}
