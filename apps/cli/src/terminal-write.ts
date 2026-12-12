import { environmentHello } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  NativeTerminalWriteUnavailable,
  TERMINAL_WRITE_TIMEOUT_MS,
  requestNativeTerminalWrite,
  terminalWriteOperationSchema,
  type TerminalWriteCall,
  type TerminalWriteError,
} from "@sigo/host-daemon/protocol-client";

import cli from "../package.json" with { type: "json" };
import { rejectRemoteComputer, requireRemoteRouting } from "./computers.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import {
  readWorkbenchCatalog,
  requireWorkbenchReference,
  unavailableWorkbench,
  type WorkbenchCatalog,
} from "./workbench-catalog.ts";
import type { TerminalRow } from "./workbench-output.ts";

export function terminalFailure(code: TerminalWriteError): CliFailure {
  switch (code) {
    case "terminal_unavailable":
    case "core_unavailable":
      return unavailableWorkbench({ kind: "unavailable", reason: code });
    case "unsupported":
      return new CliFailure(
        "failed",
        "The selected Terminal does not support this operation.",
        "sigo terminal list",
      );
    case "control_conflict":
      return new CliFailure(
        "failed",
        "The selected Terminal's input control changed.",
        "Inspect the selected Terminal before sending input.",
      );
    case "outcome_unknown":
      return new CliFailure(
        "failed",
        "The Terminal write could not be confirmed.",
        "Inspect the selected Terminal before issuing another write.",
      );
    case "exec_failed":
      return new CliFailure(
        "failed",
        "The selected Computer could not start the program.",
        "Check the executable and the Terminal's working directory.",
      );
  }
}

type Input = { action: "send"; text: string } | { action: "exec"; argv: string[] };

async function requestWrite(
  context: CliContext,
  catalog: WorkbenchCatalog,
  terminal: TerminalRow,
  input: Input,
) {
  const operation = terminalWriteOperationSchema.safeParse({
    ...input,
    reference: {
      environmentId: terminal.computerId,
      coreId: terminal.targetId,
      address: terminal.address,
    },
  });
  if (!operation.success)
    throw new CliFailure(
      "usage",
      "Enter nonempty input within the Terminal write limit.",
      `sigo terminal ${input.action} --help`,
    );

  const computer = catalog.computers.find(({ id }) => id === terminal.computerId);
  let call: TerminalWriteCall;
  if (computer?.local) call = { scope: "owner", operation: operation.data };
  else {
    if (!catalog.account || !computer?.entry)
      throw new CliFailure("sign_in_required", "Sign in to reach another Computer.", "sigo login");
    call = {
      scope: "remote",
      operation: operation.data,
      target: requireRemoteRouting(catalog.account, computer.entry),
    };
  }

  const reply = await requestNativeTerminalWrite(
    context.stateDirectory,
    environmentHello(context.runtime.release?.version ?? cli.version),
    call,
    AbortSignal.timeout(TERMINAL_WRITE_TIMEOUT_MS),
  ).catch((error: unknown) => {
    if (
      error instanceof NativeTerminalWriteUnavailable ||
      error instanceof EnvironmentUpdateRequired
    )
      throw new CliFailure(
        "failed",
        "The local Computer service and CLI could not negotiate Terminal writes.",
        "Update Sigo and restart the local Computer service.",
      );
    throw unavailableWorkbench({ kind: "unavailable", reason: "core_unavailable" });
  });
  if (reply.kind === "terminal_error") throw terminalFailure(reply.code);
  if (reply.kind !== "sent" && reply.kind !== "executed")
    rejectRemoteComputer(reply, terminal.computerId);
  return reply;
}

async function writeTerminal(context: CliContext, selector: string, input: Input): Promise<void> {
  const command = `sigo terminal ${input.action}`;
  const catalog = await readWorkbenchCatalog(context, { selector, kind: "pane", command });
  const { computerId, targetId, terminalAddress } = await requireWorkbenchReference(
    catalog,
    "pane",
    selector,
    command,
    true,
  );
  const terminal = catalog.terminalRows.find(
    (row) =>
      row.computerId === computerId && row.targetId === targetId && row.address === terminalAddress,
  );
  if (!terminal || terminal.state !== "live") throw terminalFailure("terminal_unavailable");
  const reply = await requestWrite(context, catalog, terminal, input);
  if (reply.kind === "sent" && input.action === "send") {
    await context.output.result({ type: "terminal_send", terminal });
    return;
  }
  if (reply.kind !== "executed" || input.action !== "exec")
    throw terminalFailure("outcome_unknown");

  const stdout = Buffer.from(reply.stdout, "base64");
  const stderr = Buffer.from(reply.stderr, "base64");
  const { exitCode, timedOut, truncated } = reply;
  if (context.output.json) {
    await context.output.result({
      type: "terminal_exec",
      terminal,
      stdout: stdout.toString("utf8"),
      stderr: stderr.toString("utf8"),
      exitCode,
      timedOut,
      truncated,
    });
  } else {
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    if (truncated) context.output.progress("Terminal command output was truncated.");
    if (timedOut) context.output.progress("The Terminal command timed out.");
  }
  context.process.exitCode = timedOut ? 124 : (exitCode ?? 1);
}

export async function sendTerminal(
  context: CliContext,
  _flags: Record<string, never>,
  selector: string,
  text: string,
): Promise<void> {
  await writeTerminal(context, selector, { action: "send", text });
}

export async function execTerminal(
  context: CliContext,
  _flags: Record<string, never>,
  selector: string,
  ...argv: string[]
): Promise<void> {
  await writeTerminal(context, selector, { action: "exec", argv });
}
