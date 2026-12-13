import { mkdir } from "node:fs/promises";

import { computerBrowserPath } from "@sigo/environment/contract";
import { runWithOfflineInstanceLock } from "@sigo/host-daemon/instance-lock";
import type { RemoteComputerAction } from "@sigo/host-daemon/protocol-client";
import { environmentRenameSchema } from "@sigo/relay/contract";
import { assertPrivateStateDirectory } from "@sigo/sqlite-store";

import {
  accountFailure,
  computerCatalog,
  computerName,
  connection,
  linkChanged,
  requireComputerWrite,
  requireGeneration,
  selectComputer,
  type ComputerCatalog,
} from "./computer-catalog.ts";
import { remoteComputer, reportRemoteFailure } from "./computer-remote.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { confirmChange } from "./prompt.ts";
import { openResourceWeb, type WebFlags } from "./resource-web.ts";
import { table } from "./table.ts";

export {
  accountFailure,
  computerCatalog,
  selectComputer,
  type ComputerCatalog,
} from "./computer-catalog.ts";
export {
  connectComputer,
  LocalRemoteComputerUnavailable,
  readRemoteDevices,
  rejectRemoteComputer,
  RemoteComputerAccessUnconfirmed,
  remoteComputer,
  requireRemoteRouting,
  updateComputer,
} from "./computer-remote.ts";

export async function listComputers(context: CliContext): Promise<void> {
  const { entries, quota } = await computerCatalog(context);
  const computers = entries.map(({ computer }) => computer);
  const rows = computers.map((computer) => [
    computerName(computer),
    computer.id,
    connection(computer),
    computer.local ? "This computer" : "",
  ]);
  await context.output.result(
    { type: "computer_list", computers, quota },
    [
      `Computers linked to your account (${computers.length}/${quota})`,
      ...table(rows),
      computers.length
        ? "Run sigo computer view <computer> for details."
        : "Run sigo computer link to link this computer.",
    ].join("\n"),
    true,
  );
}

export async function viewComputer(
  context: CliContext,
  { web }: WebFlags,
  ref?: string,
): Promise<void> {
  const catalog = await computerCatalog(context);
  const { computer } = await selectComputer(catalog, ref, "sigo computer view");
  if (web)
    return openResourceWeb(context, {
      path: computerBrowserPath(computer.id),
      service: catalog.service,
      localOwner: computer.local,
    });
  await context.output.result(
    { type: "computer_view", computer },
    [
      `${computerName(computer)}${computer.local ? " (This computer)" : ""}`,
      `  ID: ${computer.id}`,
      `  Status: ${connection(computer)}`,
      `  Linked: ${computer.linkedAt}`,
    ].join("\n"),
  );
}

async function mutateComputer(
  context: CliContext,
  catalog: ComputerCatalog,
  selected: ComputerCatalog["entries"][number],
  operation: Extract<RemoteComputerAction, { action: "rename" | "unlink" }>,
) {
  const { computer, generation } = selected;
  await mkdir(context.stateDirectory, { recursive: true, mode: 0o700 });
  assertPrivateStateDirectory(context.stateDirectory);
  const instance = await runWithOfflineInstanceLock(context.stateDirectory, async () => {
    if (!computer.local || operation.action === "unlink")
      throw new CliFailure(
        "computer_offline",
        "Start the local Computer service to request approval for this change.",
        computer.local ? "sigo daemon start or sigo unlink" : "sigo daemon start",
      );
    const result = await catalog.api
      .renameEnvironment(
        computer.id,
        requireGeneration(generation),
        operation.name,
        AbortSignal.timeout(15_000),
      )
      .catch(accountFailure);
    if (result === "link_changed") linkChanged();
  });
  if (instance.kind === "offline") return;
  const result = await remoteComputer(context, catalog, selected, operation);
  if (result.kind !== "renamed" && result.kind !== "unlinked")
    reportRemoteFailure("unconfirmed", computer.id);
}

export async function renameComputer(
  context: CliContext,
  _flags: Record<string, never>,
  computerOrName: string,
  name?: string,
): Promise<void> {
  const rename = environmentRenameSchema.safeParse({ name: name ?? computerOrName });
  if (!rename.success)
    throw new CliFailure(
      "usage",
      "Enter a name of 1 to 64 characters on a single line.",
      "sigo computer rename --help",
    );
  const catalog = await computerCatalog(context);
  const selected = await selectComputer(
    catalog,
    name === undefined ? undefined : computerOrName,
    "sigo computer rename",
  );
  const { computer } = selected;
  await mutateComputer(context, catalog, selected, { action: "rename", name: rename.data.name });
  await context.output.result(
    { type: "computer_rename", id: computer.id, name: rename.data.name },
    `Renamed ${computerName(computer)} to ${rename.data.name}. Run sigo computer list to see your Computers.`,
  );
}

export async function unlinkComputer(
  context: CliContext,
  { yes }: { yes: boolean },
  ref?: string,
): Promise<void> {
  const catalog = await computerCatalog(context);
  const selected = await selectComputer(catalog, ref, "sigo computer unlink");
  const { computer } = selected;
  const command = `sigo computer unlink ${computer.id}`;
  await confirmChange(yes, `Unlink ${computerName(computer)} from your account?`, command);
  await mutateComputer(context, catalog, selected, { action: "unlink" });
  await context.output.result(
    { type: "computer_unlink", id: computer.id },
    `Unlinked ${computerName(computer)} from your account. Run sigo computer list to see your Computers.`,
  );
}

export async function requireLocalDeviceComputer(
  context: CliContext,
  ref: string | undefined,
  action: string,
): Promise<void> {
  if (ref === undefined) return;
  const { computer } = await selectComputer(
    await computerCatalog(context),
    ref,
    `sigo device ${action}`,
  );
  if (computer.local) return;
  if (action !== "list") requireComputerWrite(computer);
  throw new CliFailure(
    "failed",
    "Device management requires access to the selected Computer.",
    `Run sigo device ${action} on ${computerName(computer)}.`,
  );
}
