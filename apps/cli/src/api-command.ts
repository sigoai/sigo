import { ownerDeviceCommandSchema } from "@sigo/access/contract";
import { environmentHello } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  agentCallTimeout,
  type AgentOperation,
  type AgentRecord,
} from "@sigo/host-daemon/cli-agent-contract";
import {
  agentOperationSchema,
  NativeAgentUnavailable,
  NativeDeviceManagementUnavailable,
  NativeDiagnosticsUnavailable,
  NativeTerminalWriteUnavailable,
  TERMINAL_WRITE_TIMEOUT_MS,
  NativeWorkbenchUnavailable,
  agentCallSchema,
  cliWorkbenchOperationSchema,
  readNativeDaemonDiagnostics,
  readNativeDaemonStatus,
  remoteComputerActionSchema,
  requestNativeAgent,
  requestNativeOwnerDevice,
  requestNativeOwnerWorkbench,
  requestNativeTerminalWrite,
  terminalWriteCallSchema,
  terminalWriteOperationSchema,
} from "@sigo/host-daemon/protocol-client";
import { z } from "zod";

import cli from "../package.json" with { type: "json" };
import { agentFailure } from "./agent-command.ts";
import {
  computerCatalog,
  rejectRemoteComputer,
  remoteComputer,
  requireRemoteRouting,
  selectComputer,
} from "./computers.ts";
import type { CliContext } from "./context.ts";
import { apiProcedureSchema } from "./contract.ts";
import { operationApprovalFailure } from "./operation-approval.ts";
import { CliFailure } from "./output.ts";
import { confirmChange } from "./prompt.ts";
import { terminalFailure } from "./terminal-write.ts";
import { unavailableWorkbench } from "./workbench-catalog.ts";

const maxInputBytes = 64 * 1024;
const help = "sigo api --help";
const jsonValue = z.json();
type Procedure = z.infer<typeof apiProcedureSchema>;

const computerSelector = z.string().min(1).max(512);
const remoteInput = z.strictObject({
  computer: computerSelector,
  command: remoteComputerActionSchema,
});
function scopedInput<T>(operation: z.ZodType<T>) {
  return z.discriminatedUnion("scope", [
    z.strictObject({ scope: z.literal("owner"), operation }),
    z.strictObject({ scope: z.literal("remote"), computer: computerSelector, operation }),
  ]);
}

const agentInput = scopedInput(agentOperationSchema);
const terminalInput = scopedInput(terminalWriteOperationSchema);

function validated<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new CliFailure("usage", "JSON input does not match the procedure contract.", help);
  return parsed.data;
}

async function readInput(): Promise<unknown> {
  if (process.stdin.isTTY) return undefined;
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buffer.byteLength;
    if (bytes > maxInputBytes) throw new CliFailure("usage", "API input exceeds 64 KiB.", help);
    chunks.push(buffer);
  }
  if (bytes === 0) return undefined;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, bytes));
    return JSON.parse(text);
  } catch {
    throw new CliFailure("usage", "Provide one UTF-8 JSON value on stdin.", help);
  }
}

async function selectedRemoteComputer(context: CliContext, selector: string) {
  const catalog = await computerCatalog(context);
  const selected = await selectComputer(catalog, selector, "sigo api").catch((error: unknown) => {
    if (error instanceof CliFailure && error.error.code === "usage")
      throw new CliFailure(
        "usage",
        "The Computer selector must match one Computer.",
        "sigo computer list",
      );
    throw error;
  });
  if (selected.computer.local)
    throw new CliFailure(
      "usage",
      "Select another Computer for this procedure.",
      "sigo computer list",
    );
  return { catalog, selected };
}

async function resolveScopedOperation<T>(
  context: CliContext,
  input: { scope: "owner"; operation: T } | { scope: "remote"; computer: string; operation: T },
) {
  if (input.scope === "owner") return input;
  const { catalog, selected } = await selectedRemoteComputer(context, input.computer);
  return {
    scope: "remote",
    target: requireRemoteRouting(catalog, selected),
    operation: input.operation,
  } as const;
}

const finalAgentRecord = { list: "listed", wait: "done", reply: "reply", stop: "stopped" } as const;

function readAgentRecord(
  record: AgentRecord,
  computerId: string | undefined,
  action: AgentOperation["action"],
  emit: (result: unknown) => void,
): boolean {
  if (record.kind === "error" || record.kind === "pending" || record.kind === "approval_required")
    rejectRemoteComputer(record, computerId ?? "the selected Computer");
  if (record.kind === "agent_error") throw agentFailure(record);
  if (record.kind === "reply" && record.result.status !== "sent")
    throw new CliFailure("failed", "The Request is no longer available to answer.", "sigo inbox");
  if (
    computerId &&
    (record.kind === "agent" || record.kind === "done") &&
    record.entry.reference.environmentId !== computerId
  )
    throw new CliFailure("failed", "The reply belongs to another Computer.", "sigo status");
  if (
    record.kind === "agent"
      ? action !== "list" && action !== "wait"
      : record.kind !== finalAgentRecord[action]
  )
    throw new CliFailure(
      "failed",
      "The Agent procedure returned an unexpected record.",
      "sigo status",
    );
  emit(record);
  return record.kind === "agent";
}

async function invoke(
  context: CliContext,
  procedure: Procedure,
  input: unknown,
  yes: boolean,
  emit: (result: unknown) => void,
) {
  const { stateDirectory } = context;
  const hello = environmentHello(context.runtime.release?.version ?? cli.version);
  switch (procedure) {
    case "status":
    case "diagnostics": {
      validated(z.undefined(), input);
      const output =
        procedure === "status"
          ? await readNativeDaemonStatus(stateDirectory, hello, AbortSignal.timeout(16_000))
          : await readNativeDaemonDiagnostics(stateDirectory, hello, AbortSignal.timeout(16_000));
      emit(output);
      break;
    }
    case "ownerWorkbench": {
      const operation = validated(cliWorkbenchOperationSchema, input);
      const reply = await requestNativeOwnerWorkbench(
        stateDirectory,
        hello,
        operation,
        AbortSignal.timeout(16_000),
      );
      if (reply.kind === "unavailable") throw unavailableWorkbench(reply);
      emit(reply);
      break;
    }
    case "ownerDevice": {
      const command = validated(ownerDeviceCommandSchema, input);
      if (command.action === "approve")
        await confirmChange(
          yes,
          "Does the device show the supplied verification code? Approve its access?",
          "sigo api ownerDevice",
        );
      if (
        command.action === "revoke" ||
        command.action === "deny" ||
        (command.action === "policy" && command.policy === "trust")
      )
        await confirmChange(
          yes,
          "Change which devices can access this Computer?",
          "sigo api ownerDevice",
        );
      const reply = await requestNativeOwnerDevice(
        stateDirectory,
        hello,
        command,
        AbortSignal.timeout(16_000),
      );
      if (reply.kind === "approval_required" || reply.kind === "error")
        throw operationApprovalFailure(reply);
      if (reply.kind === "missing")
        throw new CliFailure(
          "failed",
          "The device or request is no longer available.",
          "sigo device list",
        );
      emit(reply);
      break;
    }
    case "remoteComputer": {
      const { computer, command } = validated(remoteInput, input);
      const { catalog, selected } = await selectedRemoteComputer(context, computer);
      if (command.action === "unlink")
        await confirmChange(
          yes,
          "Unlink the selected Computer from its account?",
          "sigo api remoteComputer",
        );
      const reply = await remoteComputer(context, catalog, selected, command);
      if (reply.kind === "workbench" && reply.data.kind === "unavailable")
        throw unavailableWorkbench(reply.data);
      emit(reply);
      break;
    }
    case "agentCommand": {
      const selected = validated(agentInput, input);
      const call = validated(agentCallSchema, await resolveScopedOperation(context, selected));
      const computerId = call.scope === "remote" ? call.target.id : undefined;
      if (call.operation.action === "stop")
        await confirmChange(yes, "Stop the selected agent's turn?", "sigo api agentCommand");
      let finished = false;
      await requestNativeAgent(
        stateDirectory,
        hello,
        call,
        AbortSignal.timeout(agentCallTimeout(call)),
        (record) => {
          finished = !readAgentRecord(record, computerId, call.operation.action, emit);
          return !finished;
        },
      );
      if (!finished)
        throw new CliFailure("failed", "The Agent stream ended before its result.", "sigo status");
      break;
    }
    case "terminalWrite": {
      const selection = validated(terminalInput, input);
      const call = validated(
        terminalWriteCallSchema,
        await resolveScopedOperation(context, selection),
      );
      const reply = await requestNativeTerminalWrite(
        stateDirectory,
        hello,
        call,
        AbortSignal.timeout(TERMINAL_WRITE_TIMEOUT_MS),
      );
      if (reply.kind === "terminal_error") throw terminalFailure(reply.code);
      if (reply.kind !== "sent" && reply.kind !== "executed")
        rejectRemoteComputer(reply, call.operation.reference.environmentId);
      emit(reply);
      if (reply.kind === "executed")
        context.process.exitCode = reply.timedOut ? 124 : (reply.exitCode ?? 1);
      break;
    }
  }
}

export async function callApi(
  context: CliContext,
  { yes }: { yes: boolean },
  name: string,
): Promise<void> {
  const parsed = apiProcedureSchema.safeParse(name);
  if (!parsed.success) throw new CliFailure("usage", "Unknown native procedure.", help);
  const procedure = parsed.data;
  const input = await readInput();
  try {
    await invoke(context, procedure, input, yes, (value) => {
      const result = jsonValue.parse(value);
      context.output.record({ schemaVersion: 1, type: "api_result", procedure, result });
    });
  } catch (error) {
    if (error instanceof CliFailure) throw error;
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      throw new CliFailure(
        "computer_offline",
        "The Computer service is not running.",
        "sigo daemon run",
      );
    if (
      error instanceof EnvironmentUpdateRequired ||
      error instanceof NativeAgentUnavailable ||
      error instanceof NativeDeviceManagementUnavailable ||
      error instanceof NativeDiagnosticsUnavailable ||
      error instanceof NativeTerminalWriteUnavailable ||
      error instanceof NativeWorkbenchUnavailable
    )
      throw new CliFailure(
        "failed",
        "The CLI and Computer service could not negotiate the procedure.",
        "Update Sigo and restart the Computer service.",
      );
    throw new CliFailure(
      "failed",
      "Could not confirm a valid procedure reply.",
      "Check the Computer service with sigo status.",
    );
  }
}
