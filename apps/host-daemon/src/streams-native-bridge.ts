import type { IncomingMessage, ServerResponse } from "node:http";

import { ownerDeviceCommandSchema } from "@sigo/access/contract";

import { agentCallSchema, agentCallTimeout, isAgentWrite } from "./cli-agent-contract.ts";
import { writeAgentRecords } from "./cli-agent-stream.ts";
import {
  terminalWriteCallSchema,
  TERMINAL_WRITE_TIMEOUT_MS,
} from "./cli-terminal-write-contract.ts";
import { cliWorkbenchOperationSchema } from "./cli-workbench-contract.ts";
import { readJson, reject, send } from "./http-io.ts";
import { nativeCallEnvelope, readNativeCall } from "./native-caller.ts";
import type { NativeProcedures } from "./protocol-socket.ts";
import { isRemoteComputerWrite, remoteComputerCommandSchema } from "./remote-computer-contract.ts";
import { MAX_WORKBENCH_BODY_BYTES } from "./workbench.ts";

export type NativeBridgeProcedures = Pick<
  NativeProcedures,
  "diagnostics" | "terminalWrite" | "agentCommand" | "remoteComputer" | "ownerWorkbench"
> & {
  readonly ownerDevice: NonNullable<NativeProcedures["ownerDevice"]>;
};

export interface NativeBridgeOptions<Generation> {
  readonly procedures: NativeBridgeProcedures;
  readonly lifetime: AbortSignal;
  /** The active generation owning this connection, or undefined when no worker can serve it. */
  resolve(request: IncomingMessage): Generation | undefined;
  /** Track the native call so retirement can wait for it to drain. */
  track(generation: Generation, response: ServerResponse): void;
}

/**
 * HTTP request handler for the Streams worker's private bridge socket: agent, remote-computer,
 * owner-workbench, terminal-write, owner-device, and diagnostics procedures.
 */
export function createNativeBridgeHandler<Generation>(
  options: NativeBridgeOptions<Generation>,
): (request: IncomingMessage, response: ServerResponse) => void {
  const { diagnostics, ownerDevice, terminalWrite, agentCommand, remoteComputer, ownerWorkbench } =
    options.procedures;
  const lifetime = options.lifetime;

  function run(request: IncomingMessage, response: ServerResponse): void {
    const generation = options.resolve(request);
    if (!generation) return reject(response, 403, "worker_unavailable");
    if (request.method !== "POST") return reject(response, 404, "not_found");
    options.track(generation, response);
    if (request.url === "/cli-agent" && agentCommand) {
      const closed = new AbortController();
      response.once("close", () => closed.abort());
      void readJson(request, MAX_WORKBENCH_BODY_BYTES)
        .then(async (body) => {
          if (response.destroyed) return;
          const call = readNativeCall(
            agentCallSchema,
            body,
            (legacy) => !isAgentWrite(legacy.operation),
          );
          if (!call) return reject(response, 400, "invalid_request");
          const signal = AbortSignal.any([
            closed.signal,
            lifetime,
            AbortSignal.timeout(agentCallTimeout(call.command)),
          ]);
          await writeAgentRecords(response, agentCommand(call.command, signal, call.caller));
        })
        .catch(() => {
          if (response.headersSent) response.destroy();
          else reject(response, 503, "agent_unavailable");
        });
      return;
    }
    if (request.url === "/remote-computer" && remoteComputer) {
      void readJson(request, MAX_WORKBENCH_BODY_BYTES)
        .then(async (body) => {
          if ((request.destroyed && !request.complete) || response.destroyed) return;
          const command = readNativeCall(
            remoteComputerCommandSchema,
            body,
            (input) => !isRemoteComputerWrite(input),
          );
          if (!command) return reject(response, 400, "invalid_request");
          send(response, 200, await remoteComputer(command.command, command.caller));
        })
        .catch(() => reject(response, 503, "remote_computer_unavailable"));
      return;
    }
    if (request.url === "/owner-workbench" && ownerWorkbench) {
      const controller = new AbortController();
      response.once("close", () => controller.abort());
      void readJson(request, MAX_WORKBENCH_BODY_BYTES)
        .then(async (body) => {
          if ((request.destroyed && !request.complete) || response.destroyed) return;
          const operation = readNativeCall(cliWorkbenchOperationSchema, body, () => true);
          if (!operation) return reject(response, 400, "invalid_request");
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
          send(response, 200, await ownerWorkbench(operation.command, signal, operation.caller));
        })
        .catch(() => reject(response, 503, "core_unavailable"));
      return;
    }
    if (request.url === "/terminal-write" && terminalWrite) {
      const closed = new AbortController();
      response.once("close", () => closed.abort());
      void readJson(request, MAX_WORKBENCH_BODY_BYTES)
        .then(async (body) => {
          if (response.destroyed) return;
          const call = nativeCallEnvelope(terminalWriteCallSchema).safeParse(body);
          if (!call.success) return reject(response, 400, "invalid_request");
          const signal = AbortSignal.any([
            closed.signal,
            lifetime,
            AbortSignal.timeout(TERMINAL_WRITE_TIMEOUT_MS),
          ]);
          send(response, 200, await terminalWrite(call.data.command, call.data.caller, signal));
        })
        .catch(() => reject(response, 503, "terminal_unavailable"));
      return;
    }
    if (request.url === "/owner-device") {
      void readJson(request, MAX_WORKBENCH_BODY_BYTES)
        .then(async (body) => {
          if ((request.destroyed && !request.complete) || response.destroyed) return;
          const command = readNativeCall(
            ownerDeviceCommandSchema,
            body,
            ({ action }) => action === "list",
          );
          if (!command) return reject(response, 400, "invalid_request");
          send(response, 200, await ownerDevice(command.command, command.caller));
        })
        .catch(() => reject(response, 503, "access_unavailable"));
      return;
    }
    if (request.url !== "/diagnostics" || !diagnostics) return reject(response, 404, "not_found");
    void diagnostics().then(
      (report) => send(response, 200, report),
      () => reject(response, 503, "diagnostics_unavailable"),
    );
  }

  return run;
}
