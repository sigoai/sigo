import {
  createProto,
  DOMAIN_CODES,
  isDaemonRpcError,
  ScratchFileTargetSchema,
  ScratchSpaceTargetSchema,
  ScratchTerminalTargetSchema,
  StatusCode,
  TerminalDirectoryService,
  WorktreeService,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import type { ScratchSummonReceipt, ScratchSummonTarget, TerminalReference } from "../contract.ts";
import { terminalReferenceSchema } from "../contract.ts";

// Typed client for terminal actions on one computer. Failures keep their `DaemonRpcError` status and
// domain code, so a caller can tell a refused action from one whose outcome is unknown.

const DIRECTORY_DEADLINE_MS = 20_000;
const SCRATCH_DEADLINE_MS = 15_000;

function options(deadlineMs: number, signal: AbortSignal | undefined) {
  return { deadlineMs, ...(signal && { signal }) };
}

function encodeReference({ environmentId, coreId, terminalId }: TerminalReference) {
  return { environmentId, coreId, terminalId };
}

/** Run an exited program again in a new terminal, and return the new terminal's ID. */
export async function rerunTerminal(
  rpc: DaemonRpcClient,
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<string> {
  const { terminalId } = await rpc.unary(
    TerminalDirectoryService.method.rerunTerminal,
    { reference: encodeReference(reference) },
    options(DIRECTORY_DEADLINE_MS, signal),
  );
  return terminalId;
}

/** Last screen of a finished terminal, or null when the core no longer has the terminal. */
export async function readFinishedScreen(
  rpc: DaemonRpcClient,
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const { text } = await rpc.unary(
      TerminalDirectoryService.method.readFinishedScreen,
      { reference: encodeReference(reference) },
      options(DIRECTORY_DEADLINE_MS, signal),
    );
    return text;
  } catch (error) {
    if (
      isDaemonRpcError(error) &&
      (error.domainCode === DOMAIN_CODES.TERMINAL_UNAVAILABLE ||
        error.status === StatusCode.NOT_FOUND)
    )
      return null;
    throw error;
  }
}

function encodeScratchTarget(target: ScratchSummonTarget) {
  switch (target.kind) {
    case "terminal":
      return {
        case: "terminal" as const,
        value: createProto(ScratchTerminalTargetSchema, {
          reference: encodeReference(target.reference),
        }),
      };
    case "file": {
      const { environmentId, coreId, path } = target;
      return {
        case: "file" as const,
        value: createProto(ScratchFileTargetSchema, { environmentId, coreId, path }),
      };
    }
    case "space": {
      const { environmentId, coreId, spaceId } = target;
      return {
        case: "space" as const,
        value: createProto(ScratchSpaceTargetSchema, { environmentId, coreId, spaceId }),
      };
    }
  }
}

/** Start or reuse the Scratch terminal of the target's checkout root. */
export async function summonScratch(
  rpc: DaemonRpcClient,
  target: ScratchSummonTarget,
  signal?: AbortSignal,
): Promise<ScratchSummonReceipt> {
  const { reference, root, name } = await rpc.unary(
    WorktreeService.method.summonScratch,
    { target: encodeScratchTarget(target) },
    options(SCRATCH_DEADLINE_MS, signal),
  );
  return { reference: terminalReferenceSchema.parse(reference), root, name };
}

/** Remove a Scratch terminal from its core. */
export async function removeScratch(
  rpc: DaemonRpcClient,
  reference: TerminalReference,
  signal?: AbortSignal,
): Promise<void> {
  await rpc.unary(
    WorktreeService.method.removeScratch,
    { reference: encodeReference(reference) },
    options(SCRATCH_DEADLINE_MS, signal),
  );
}
