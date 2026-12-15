import {
  FINISHED_TERMINAL_SCREEN_PATH,
  finishedTerminalScreenSchema,
  SCRATCH_REMOVE_PATH,
  SCRATCH_SUMMON_PATH,
  scratchRemoveReceiptSchema,
  scratchSummonReceiptSchema,
  terminalRerunReceiptSchema,
  type ScratchSummonReceipt,
  type ScratchSummonTarget,
  type TerminalReference,
} from "@sigo/terminals/contract";

import type { EnvironmentClient } from "./environment-api.ts";
import {
  readProtoLocalFinishedScreen,
  rerunProtoLocalTerminal,
  shouldUseProtoLocalTerminalDirectory,
} from "./terminal-directory-proto.ts";

/** Reruns an exited program: the Environment starts a new terminal and updates the layout pane to display it, returning the new terminal address. */
export async function rerunTerminal(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal?: AbortSignal,
) {
  if (shouldUseProtoLocalTerminalDirectory(client)) {
    return rerunProtoLocalTerminal(reference, signal);
  }
  const reply = await client.api
    .post("/api/terminal/rerun", { json: { reference }, ...(signal && { signal }) })
    .json();
  return terminalRerunReceiptSchema.parse(reply).address;
}

/** Summon or reuse the per-root Scratch terminal for the focused terminal, File pane, or Space. */
export async function summonScratch(
  client: EnvironmentClient,
  targetOrReference: ScratchSummonTarget | TerminalReference,
  signal?: AbortSignal,
): Promise<ScratchSummonReceipt> {
  const target: ScratchSummonTarget =
    "kind" in targetOrReference
      ? targetOrReference
      : { kind: "terminal", reference: targetOrReference };
  const reply = await client.api
    .post(SCRATCH_SUMMON_PATH, { json: { target }, ...(signal && { signal }) })
    .json();
  return scratchSummonReceiptSchema.parse(reply);
}

/** Remove an exited Scratch terminal from core (`terminal.kill` + `terminal.rm`). */
export async function removeScratch(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<void> {
  const reply = await client.api
    .post(SCRATCH_REMOVE_PATH, { json: { reference }, ...(signal && { signal }) })
    .json();
  scratchRemoveReceiptSchema.parse(reply);
}

export async function finishedTerminalScreen(
  client: EnvironmentClient,
  reference: TerminalReference,
  signal: AbortSignal,
): Promise<string | null> {
  if (shouldUseProtoLocalTerminalDirectory(client)) {
    return readProtoLocalFinishedScreen(reference, signal);
  }
  const reply = await client.api.post(FINISHED_TERMINAL_SCREEN_PATH, {
    json: { reference },
    signal,
    throwHttpErrors: (status) => status !== 404,
  });
  if (reply.status === 404) return null;
  return finishedTerminalScreenSchema.parse(await reply.json()).text;
}
