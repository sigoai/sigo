import { mkdir } from "node:fs/promises";

import type { OwnerDeviceCommand, OwnerDeviceResult } from "@sigo/access/contract";
import { Access } from "@sigo/access/server";
import { environmentHello } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { runWithOfflineInstanceLock } from "@sigo/host-daemon/instance-lock";
import {
  NativeDeviceManagementUnavailable,
  requestNativeOwnerDevice,
} from "@sigo/host-daemon/protocol-client";
import { assertPrivateStateDirectory } from "@sigo/sqlite-store";

import cli from "../package.json" with { type: "json" };
import type { CliContext } from "./context.ts";
import { operationApprovalFailure } from "./operation-approval.ts";
import { CliFailure } from "./output.ts";

export async function runOwnerDeviceCommand(
  context: CliContext,
  command: OwnerDeviceCommand,
): Promise<Exclude<OwnerDeviceResult, { kind: "approval_required" | "error" }>> {
  const { stateDirectory, runtime } = context;
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  assertPrivateStateDirectory(stateDirectory);
  const instance = await runWithOfflineInstanceLock(stateDirectory, () => {
    if (command.action !== "list" && !(command.action === "policy" && command.policy === "approve"))
      throw new CliFailure(
        "computer_offline",
        "Changing device access requires the Computer service.",
        "Start the Computer service with sigo daemon run.",
      );
    const access = new Access(stateDirectory);
    try {
      return access.runOwnerDeviceCommand(command);
    } finally {
      access.close();
    }
  });
  if (instance.kind === "offline") {
    const result = instance.value;
    if (result.kind === "approval_required" || result.kind === "error")
      throw operationApprovalFailure(result);
    return result;
  }
  if (runtime.release?.key)
    await (await import("./update-command.ts")).updateOlderLocalDaemon(context);
  try {
    const result = await requestNativeOwnerDevice(
      stateDirectory,
      environmentHello(runtime.release?.version ?? cli.version),
      command,
      AbortSignal.timeout(6000),
    );
    if (result.kind === "approval_required" || result.kind === "error")
      throw operationApprovalFailure(result);
    return result;
  } catch (error) {
    if (error instanceof CliFailure) throw error;
    if (
      error instanceof EnvironmentUpdateRequired ||
      error instanceof NativeDeviceManagementUnavailable
    )
      throw new CliFailure(
        "failed",
        "The running Computer service and this Sigo CLI use different device management protocols.",
        error instanceof EnvironmentUpdateRequired && error.action === "update_client"
          ? "Install the latest Sigo CLI."
          : "Update Sigo on this computer and restart the Computer service.",
      );
    throw new CliFailure(
      "computer_offline",
      "Could not confirm device management with the Computer service.",
      "Check the Computer service, then run sigo device list to verify its state.",
    );
  }
}
