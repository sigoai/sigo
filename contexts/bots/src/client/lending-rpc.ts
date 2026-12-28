import { TasksService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import type {
  LendTerminalRequest,
  LentTerminal,
  TakeBackTerminalRequest,
  TerminalLendable,
} from "../contract/lending.ts";
import type { LocalTask } from "../contract/local-tasks.ts";
import { decodeLendable } from "./lending-codec.ts";
import { decodeLocalTask } from "./local-task-codec.ts";

/** Says whether a terminal can be lent, and to which Bots. It changes nothing. */
export async function checkLendable(
  rpc: DaemonRpcClient,
  terminal: LentTerminal,
  signal?: AbortSignal,
): Promise<TerminalLendable> {
  const reply = await rpc.unary(
    TasksService.method.checkLendable,
    { terminal: { ...terminal } },
    signal && { signal },
  );
  return decodeLendable(reply);
}

/** Lends a terminal and gives its Task, whose words the Bot still has to write. */
export async function lendTerminal(
  rpc: DaemonRpcClient,
  request: LendTerminalRequest,
  signal?: AbortSignal,
): Promise<LocalTask> {
  const reply = await rpc.unary(
    TasksService.method.lendTerminal,
    { ...request, terminal: { ...request.terminal } },
    signal && { signal },
  );
  return decodeLocalTask(reply.task);
}

/** Ends a loan. When it returns, the Bot types nothing there any more. */
export async function takeBackTerminal(
  rpc: DaemonRpcClient,
  request: TakeBackTerminalRequest,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(
    TasksService.method.takeBackTerminal,
    { terminal: { ...request.terminal }, operationId: request.operationId },
    signal && { signal },
  );
}

export async function dismissLendProposal(
  rpc: DaemonRpcClient,
  request: { readonly botId: string; readonly proposalId: string },
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(TasksService.method.dismissLendProposal, { ...request }, signal && { signal });
}
