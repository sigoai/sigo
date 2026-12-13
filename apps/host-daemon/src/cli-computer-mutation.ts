import { AccountApi, AccountSessionExpired } from "@sigo/accounts/client";
import {
  loadAccountLink,
  markAccountLinkUnlinked,
  withAccountLinkMutation,
} from "@sigo/environment/server";

import type { RemoteComputerCommand, RemoteComputerResult } from "./remote-computer-contract.ts";

/** Account-owned Computer metadata stays editable when the target Computer is offline. */
export async function mutateAccountComputer(
  stateDirectory: string,
  environmentId: string,
  command: Extract<RemoteComputerCommand, { action: "rename" | "unlink" }>,
  signal: AbortSignal,
): Promise<RemoteComputerResult> {
  const api = new AccountApi(new URL(command.service), {
    bearer: () => command.bearer,
    redirect: "error",
  });
  const link = loadAccountLink(stateDirectory);
  if (!link || link.unlinkedAt || link.service !== command.service)
    return { kind: "error", code: "account_mismatch" };
  try {
    const session = await api.readSession(signal);
    if (!session) return { kind: "error", code: "sign_in_required" };
    if (session.user.id !== link.accountId) return { kind: "error", code: "account_mismatch" };
  } catch {
    return { kind: "error", code: "failed" };
  }

  return withAccountLinkMutation(stateDirectory, signal, async () => {
    const current = loadAccountLink(stateDirectory);
    if (
      !current ||
      current.unlinkedAt ||
      current.service !== link.service ||
      current.accountId !== link.accountId ||
      current.linkedAt.getTime() !== link.linkedAt.getTime()
    )
      return { kind: "error", code: "link_changed" };
    signal.throwIfAborted();
    try {
      if (command.action === "rename") {
        const result = await api.renameEnvironment(
          command.id,
          command.generation,
          command.name,
          signal,
        );
        return result === "renamed" ? { kind: result } : { kind: "error", code: result };
      }
      const result = await api.removeEnvironment(command.id, command.generation, signal);
      if (result === "link_changed" || result === "unlink_pending")
        return { kind: "error", code: result };
      if (result !== "removed") return { kind: "error", code: "sign_in_required" };
      if (command.id === environmentId)
        markAccountLinkUnlinked(stateDirectory, current, new Date());
      return { kind: "unlinked" };
    } catch (error: unknown) {
      return {
        kind: "error",
        code: error instanceof AccountSessionExpired ? "sign_in_required" : "unconfirmed",
      };
    }
  });
}
