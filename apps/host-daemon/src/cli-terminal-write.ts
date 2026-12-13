import { isAbsolute } from "node:path";

import {
  CoreRpcError,
  isCoreFailure,
  isWriteOutcomeUnknown,
  type CoreSessions,
} from "@sigo/environment/server";
import type { ControlHolder, ControlVersion, TerminalReference } from "@sigo/terminals/contract";
import type { TerminalControl } from "@sigo/terminals/server";
import { z } from "zod";

import {
  TERMINAL_EXEC_OUTPUT_BYTES,
  type TerminalWriteError,
  type TerminalWriteExecution,
  type TerminalWriteOperation,
} from "./cli-terminal-write-contract.ts";

const dimension = z.number().int().positive().max(65_535);
const directory = z.string().min(1).max(4096);
const factsSchema = z.object({
  address: z.string(),
  state: z.enum(["live", "finished"]),
  cols: dimension.nullish(),
  rows: dimension.nullish(),
  cwd: directory.nullish(),
  foreground: z.object({ cwd: directory.nullish() }).nullish(),
});

function failure(
  code: TerminalWriteError,
): Extract<TerminalWriteExecution, { kind: "terminal_error" }> {
  return { kind: "terminal_error", code };
}

async function sendInput(
  control: TerminalControl,
  reference: TerminalReference,
  holder: ControlHolder,
  grid: { cols: number; rows: number },
  text: string,
  signal: AbortSignal,
  active: () => boolean,
): Promise<TerminalWriteExecution> {
  const session = crypto.randomUUID();
  const observed: { version?: ControlVersion } = {};
  const unwatch = control.watch(
    reference,
    session,
    (event) => {
      observed.version = event;
    },
    holder,
  );
  signal.addEventListener("abort", unwatch, { once: true });
  try {
    const { version } = observed;
    if (!version || signal.aborted || !active()) return failure("core_unavailable");
    const receipt = await control.take(session, version, grid, holder);
    if (receipt === "conflict") return failure("control_conflict");
    if (receipt === "unavailable" || signal.aborted || !active())
      return failure("terminal_unavailable");
    // A receipt belongs to the stream that requested it. Later control changes invalidate this write.
    const outcome = control.input(
      session,
      { streamId: version.streamId, ...receipt },
      Buffer.from(text, "utf8"),
    );
    switch (outcome) {
      case "accepted":
        return { kind: "sent" };
      case "unknown":
        return failure("outcome_unknown");
      case "conflict":
        return failure("control_conflict");
      case "unavailable":
        return failure("terminal_unavailable");
    }
  } finally {
    signal.removeEventListener("abort", unwatch);
    unwatch();
  }
}

export interface TerminalWriteExecutor {
  (
    operation: TerminalWriteOperation,
    holder: ControlHolder,
    signal: AbortSignal,
    active?: () => boolean,
  ): Promise<TerminalWriteExecution>;
}

export function createCliTerminalWrite(
  coreSessions: CoreSessions,
  environmentId: string,
  control: TerminalControl,
): TerminalWriteExecutor {
  return async (operation, holder, signal, active = () => true) => {
    const { reference } = operation;
    if (reference.environmentId !== environmentId || reference.address.includes("/"))
      return failure("terminal_unavailable");
    try {
      const core = await coreSessions.find(reference.coreId, signal);
      if (
        !core ||
        (core.machine &&
          (core.machine.state !== "connected" ||
            core.machine.targetStatus?.state === "identity_mismatch"))
      )
        return failure("core_unavailable");
      const facts = factsSchema.safeParse(await core.terminal(reference.address, signal));
      const address = core.machine
        ? `${core.machine.name}/${reference.address}`
        : reference.address;
      if (!facts.success || facts.data.state !== "live" || facts.data.address !== address)
        return failure("terminal_unavailable");
      if (!active()) return failure("core_unavailable");
      signal.throwIfAborted();
      if (operation.action === "send") {
        const { cols, rows } = facts.data;
        if (!cols || !rows) return failure("unsupported");
        return await sendInput(
          control,
          reference,
          holder,
          { cols, rows },
          operation.text,
          signal,
          active,
        );
      }

      const cwd = facts.data.foreground?.cwd ?? facts.data.cwd;
      if (!cwd || !isAbsolute(cwd)) return failure("unsupported");
      const result = await core.exec({ argv: operation.argv, cwd, timeoutSeconds: 10 }, signal);
      const stdout = result.stdout.subarray(0, TERMINAL_EXEC_OUTPUT_BYTES);
      const stderr = result.stderr.subarray(0, TERMINAL_EXEC_OUTPUT_BYTES - stdout.length);
      return {
        kind: "executed",
        stdout: stdout.toString("base64"),
        stderr: stderr.toString("base64"),
        exitCode: result.code,
        timedOut: result.timedOut,
        truncated:
          result.truncated ||
          stdout.length + stderr.length < result.stdout.length + result.stderr.length,
      };
    } catch (error) {
      if (isWriteOutcomeUnknown(error)) return failure("outcome_unknown");
      if (error instanceof CoreRpcError) {
        if (error.kind === "not_found" || error.kind === "finished")
          return failure("terminal_unavailable");
        if (error.kind === "needs_update" || error.rpcCode === -32601)
          return failure("unsupported");
        if (error.kind === "spawn_failed") return failure("exec_failed");
      }
      if (isCoreFailure(error) || signal.aborted) return failure("core_unavailable");
      throw error;
    }
  };
}
