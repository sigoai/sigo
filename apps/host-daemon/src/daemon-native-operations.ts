import type { OwnerDeviceCommand, OwnerDeviceResult } from "@sigo/access/contract";
import { environmentName } from "@sigo/environment/server";
import type { CoreSessions } from "@sigo/environment/server";
import type { TerminalReference } from "@sigo/terminals/contract";
import type { TerminalControl } from "@sigo/terminals/server";

import type { AccessAuthority } from "./access-authority.ts";
import { mutateAccountComputer } from "./cli-computer-mutation.ts";
import { createCliTerminalAttach } from "./cli-terminal-attach.ts";
import { createTerminalWriteProcedure } from "./cli-terminal-write-remote.ts";
import { createCliTerminalWrite } from "./cli-terminal-write.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import type { NativeCaller } from "./native-caller.ts";
import type { OperationApprovals } from "./operation-approvals.ts";
import type { RemoteComputerCommand, RemoteComputerResult } from "./remote-computer-contract.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";

export interface NativeOperationsOptions {
  readonly options: HostDaemonOptions;
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly coreSessions: CoreSessions;
  readonly access: AccessAuthority;
  readonly operationApprovals: OperationApprovals;
  readonly dataChannels: TerminalDataChannels;
  readonly terminalControl: TerminalControl;
  readonly remoteComputer: ReturnType<typeof import("./remote-computer.ts").createRemoteComputers>;
  readonly allowTerminalWrites: () => boolean;
  readonly shutdown: AbortSignal;
  readonly watchCore: (controller: AbortController) => () => void;
}

/** Native (Streams/CLI socket) procedures for device commands, remote computers, terminal attach, and writes. */
export interface NativeOperations {
  readonly ownerDevice: (
    command: OwnerDeviceCommand,
    caller: NativeCaller,
  ) => Promise<OwnerDeviceResult>;
  readonly nativeRemoteComputer: (
    command: RemoteComputerCommand,
    caller: NativeCaller,
  ) => Promise<RemoteComputerResult>;
  readonly needsMachineAdmission: (
    reference: TerminalReference,
    signal: AbortSignal,
  ) => Promise<boolean>;
  readonly ownerAttach: ReturnType<typeof createCliTerminalAttach>;
  readonly terminalWrite: ReturnType<typeof createTerminalWriteProcedure>;
}

export function createNativeOperations(deps: NativeOperationsOptions): NativeOperations {
  const {
    options,
    stateDirectory,
    environmentId,
    coreSessions,
    access,
    operationApprovals,
    dataChannels,
    terminalControl,
    remoteComputer,
    allowTerminalWrites,
    watchCore,
  } = deps;
  const shutdown = { signal: deps.shutdown };

  async function ownerDevice(
    command: OwnerDeviceCommand,
    caller: NativeCaller,
  ): Promise<OwnerDeviceResult> {
    if (command.action === "list" || (command.action === "policy" && command.policy === "approve"))
      return access.runOwnerDeviceCommand(command);
    const labels = {
      policy: "Allow new devices automatically",
      approve: "Approve new device",
      confirm: "Confirm device",
      deny: "Decline new device",
      restore: "Restore device access",
      revoke: "Revoke device access",
    };
    const state = await access.ownerDevices();
    const deviceId = "deviceId" in command ? command.deviceId : undefined;
    const name = deviceId
      ? (state.devices.find(({ id }) => id === deviceId)?.name ??
        state.approvals.find((entry) => entry.deviceId === deviceId)?.name)
      : undefined;
    const target = deviceId
      ? name
        ? `${name} (${deviceId.slice(0, 8)})`
        : deviceId
      : environmentName();
    return operationApprovals.run(
      caller,
      { action: labels[command.action], target },
      async (signal) => {
        signal.throwIfAborted();
        return access.runOwnerDeviceCommand(command);
      },
      undefined,
      (result) => result.kind === "applied",
    );
  }

  function nativeRemoteComputer(
    command: RemoteComputerCommand,
    caller: NativeCaller,
  ): Promise<RemoteComputerResult> {
    if (command.action === "rename" || command.action === "unlink") {
      const local = command.id === environmentId;
      const execute = (signal: AbortSignal) =>
        mutateAccountComputer(
          stateDirectory,
          environmentId,
          command,
          AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        );
      if (local && command.action === "rename") return execute(shutdown.signal);
      if (!local && !options.allowRemoteWrites)
        return Promise.resolve({ kind: "error", code: "remote_write_disabled" });
      return operationApprovals.run(
        caller,
        {
          action:
            command.action === "rename" ? `Rename Computer to ${command.name}` : "Unlink Computer",
          target: command.id,
        },
        execute,
        undefined,
        (result) => {
          if (result.kind === "error" && result.code === "unconfirmed")
            throw new Error("The Computer change outcome is unknown.");
          return result.kind === "renamed" || result.kind === "unlinked";
        },
      );
    }
    if (command.action !== "update") return remoteComputer(command);
    if (!options.allowRemoteWrites)
      return Promise.resolve({ kind: "error", code: "remote_write_disabled" });
    return operationApprovals.run(
      caller,
      { action: "Update Sigo", target: command.id },
      (signal) => remoteComputer(command, signal),
      undefined,
      (result) => {
        if (result.kind === "error" && result.code === "unconfirmed")
          throw new Error("The signed update outcome is unknown.");
        return result.kind === "update_started";
      },
    );
  }

  async function needsMachineAdmission(reference: TerminalReference, signal: AbortSignal) {
    if (reference.address.includes("/")) return true;
    const targets = await coreSessions.list(signal);
    return targets.some(
      ({ coreId, machine }) => coreId === reference.coreId && machine !== undefined,
    );
  }

  const ownerAttach = createCliTerminalAttach({
    dataChannels,
    environmentId,
    remote: remoteComputer,
    allowWrites: allowTerminalWrites,
    needsMachineAdmission,
    admit: (caller, target, take, signal) =>
      operationApprovals.run(
        caller,
        {
          action: "Take control of Terminal",
          target: `${target.environmentId} / ${target.coreId} / ${target.address}`,
        },
        take,
        signal,
        (taken) => taken,
      ),
    watchCore,
    shutdown: shutdown.signal,
  });
  const serveTerminalWrite = createCliTerminalWrite(coreSessions, environmentId, terminalControl);
  const terminalWrite = createTerminalWriteProcedure({
    serve: serveTerminalWrite,
    coreSessions,
    environmentId,
    remote: remoteComputer,
    allowWrites: options.allowRemoteWrites === true,
    shutdown: shutdown.signal,
    admit: (caller, facts, execute, signal) =>
      operationApprovals.run(caller, facts, execute, signal, (result) => {
        if (result.kind === "terminal_error" && result.code === "outcome_unknown")
          throw new Error("Terminal write outcome is unknown.");
        return result.kind === "sent" || result.kind === "executed";
      }),
  });

  return {
    ownerDevice,
    nativeRemoteComputer,
    needsMachineAdmission,
    ownerAttach,
    terminalWrite,
  };
}
