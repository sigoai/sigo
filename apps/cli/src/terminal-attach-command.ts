import { randomUUID } from "node:crypto";

import type { TerminalAttachCall } from "@sigo/host-daemon/protocol-client";

import { prepareCloudAttachment } from "./cloud-terminal-attach.ts";
import { requireRemoteRouting } from "./computers.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { attachSignals, runTerminalAttachment } from "./terminal-attachment.ts";
import {
  readWorkbenchCatalog,
  requireWorkbenchReference,
  unavailableWorkbench,
} from "./workbench-catalog.ts";

export async function attachTerminal(
  context: CliContext,
  _flags: Record<string, never>,
  selector?: string,
): Promise<void> {
  if (!process.stdin.isTTY)
    throw new CliFailure("usage", "Terminal attach requires a TTY on stdin.", "sigo terminal view");
  if (!context.output.json && !process.stdout.isTTY)
    throw new CliFailure(
      "usage",
      "Raw Terminal attach requires a TTY on stdout.",
      "sigo terminal attach --json",
    );

  const command = "sigo terminal attach";
  const cancellation = new AbortController();
  const stop = () => cancellation.abort();
  let deadline: AbortSignal | undefined;
  for (const signal of attachSignals) process.on(signal, stop);
  const catalog = await readWorkbenchCatalog(context, {
    selector,
    kind: "pane",
    command,
    async prepareRemote(account, entry, read) {
      const prepared = await prepareCloudAttachment(
        context,
        account,
        entry,
        read,
        cancellation.signal,
      );
      deadline = prepared.deadline;
      return prepared.catalog;
    },
  })
    .catch((error: unknown) => {
      if (!cancellation.signal.aborted) throw error;
    })
    .finally(() => {
      for (const signal of attachSignals) process.off(signal, stop);
    });
  if (!catalog || cancellation.signal.aborted) return;
  const { computerId, targetId, terminalAddress } = await requireWorkbenchReference(
    catalog,
    "pane",
    selector,
    command,
  );
  const computer = catalog.computers.find(({ id }) => id === computerId);
  if (!targetId || !terminalAddress || !computer)
    throw unavailableWorkbench({ kind: "unavailable", reason: "terminal_unavailable" });
  const reference = { environmentId: computerId, coreId: targetId, address: terminalAddress };
  let call: TerminalAttachCall;
  if (computer.local) call = { scope: "owner", reference, clientId: randomUUID() };
  else {
    if (!computer.entry || !catalog.account)
      throw new CliFailure(
        "sign_in_required",
        "Sign in to attach to another Computer.",
        "sigo login",
      );
    call = {
      scope: "remote",
      reference,
      target: requireRemoteRouting(catalog.account, computer.entry),
    };
  }
  const geometry = process.stdout.isTTY
    ? process.stdout
    : process.stderr.isTTY
      ? process.stderr
      : undefined;
  await runTerminalAttachment(context, call, process.stdin, process.stdout, geometry, deadline);
}
