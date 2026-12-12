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
import { PUSH_REGISTRATION_CASCADE } from "@sigo/notifications/server";
import { assertPrivateStateDirectory } from "@sigo/sqlite-store";

import cli from "../package.json" with { type: "json" };
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";

export async function runOwnerDeviceCommand(
  context: CliContext,
  command: OwnerDeviceCommand,
): Promise<OwnerDeviceResult> {
  const { stateDirectory, runtime } = context;
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  assertPrivateStateDirectory(stateDirectory);
  const instance = await runWithOfflineInstanceLock(stateDirectory, () => {
    const access = new Access(
      stateDirectory,
      undefined,
      command.action === "revoke" ? [PUSH_REGISTRATION_CASCADE] : [],
    );
    try {
      return access.runOwnerDeviceCommand(command);
    } finally {
      access.close();
    }
  });
  if (instance.kind === "offline") return instance.value;
  if (runtime.release?.key)
    await (await import("./update-command.ts")).updateOlderLocalDaemon(context);
  try {
    return await requestNativeOwnerDevice(
      stateDirectory,
      environmentHello(runtime.release?.version ?? cli.version),
      command,
      AbortSignal.timeout(2500),
    );
  } catch (error) {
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
