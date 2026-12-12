import { AccountSessionExpired } from "@sigo/accounts/client";
import { loadEnvironmentId, markAccountLinkUnlinked } from "@sigo/environment/server";
import { environmentRenameSchema } from "@sigo/relay/contract";

import { checkLocalAccount, resolveAccount } from "./account-session.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { confirmChange } from "./prompt.ts";
import { requireReference } from "./reference-command.ts";
import { referenceControlCharacters, referencePart } from "./reference-grammar.ts";
import { table } from "./table.ts";

function accountFailure(error: unknown): never {
  if (error instanceof AccountSessionExpired)
    throw new CliFailure("sign_in_required", "Sign in to your Sigo account.", "sigo login");
  throw new CliFailure(
    "failed",
    "The Service could not complete the Computer request.",
    "sigo computer list",
  );
}

async function computerCatalog(context: CliContext) {
  const { api, service, account } = await resolveAccount(context);
  const link = checkLocalAccount(context, service, account.id);
  const localId = link ? loadEnvironmentId(context.stateDirectory) : undefined;
  const { quota, environments } = await api.readEnvironments().catch(accountFailure);
  return {
    api,
    link,
    quota,
    entries: environments.map(
      ({ id, name, online, latencyMs, linkedAt, lastSeenAt, generation }) => ({
        generation,
        computer: {
          id,
          name,
          local: id === localId,
          online,
          latencyMs,
          linkedAt: linkedAt.toISOString(),
          lastSeenAt: lastSeenAt?.toISOString() ?? null,
        },
      }),
    ),
  };
}

type ComputerCatalog = Awaited<ReturnType<typeof computerCatalog>>;
type Computer = ComputerCatalog["entries"][number]["computer"];

async function selectComputer(
  { entries }: ComputerCatalog,
  ref: string | undefined,
  command: string,
) {
  const local = entries.find(({ computer }) => computer.local);
  const selector = ref ?? (local && referencePart(local.computer.id, /[%:/]/gu));
  const { computerId } = await requireReference({
    kind: "computer",
    catalog: entries.map(({ computer: { id, name } }) => ({ id, name, targets: [] })),
    ...(selector !== undefined && { selector }),
    command,
  });
  const selected = entries.find(({ computer }) => computer.id === computerId);
  if (!selected) throw new CliFailure("failed", "Computer link unavailable.", "sigo computer list");
  return selected;
}

function computerName(computer: Computer): string {
  return computer.name.replaceAll(referenceControlCharacters, " ");
}

function connection(computer: Computer): string {
  if (computer.online)
    return computer.latencyMs === null ? "Online" : `Online (${computer.latencyMs} ms)`;
  return computer.lastSeenAt ? `Offline (last online ${computer.lastSeenAt})` : "Offline";
}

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
  _flags: Record<string, never>,
  ref?: string,
): Promise<void> {
  const { computer } = await selectComputer(
    await computerCatalog(context),
    ref,
    "sigo computer view",
  );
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

function requireComputerWrite(computer: Computer): void {
  if (!computer.local && process.env.SIGO_ALLOW_REMOTE_WRITES !== "1")
    throw new CliFailure(
      "remote_write_disabled",
      "Cross-Computer writes are disabled.",
      "Run the command on the selected Computer.",
    );
}

function requireGeneration(generation: string | undefined): string {
  if (generation) return generation;
  throw new CliFailure(
    "failed",
    "This Service does not report Computer link generations.",
    "Update the Service and run sigo computer list.",
  );
}

function linkChanged(): never {
  throw new CliFailure(
    "failed",
    "The Computer's account link changed before the operation completed.",
    "Run sigo computer list and confirm the current link.",
  );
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
  const { computer, generation } = await selectComputer(
    catalog,
    name === undefined ? undefined : computerOrName,
    "sigo computer rename",
  );
  requireComputerWrite(computer);
  const tag = requireGeneration(generation);
  const result = await catalog.api
    .renameEnvironment(computer.id, tag, rename.data.name)
    .catch(accountFailure);
  if (result === "link_changed") linkChanged();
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
  const { computer, generation } = await selectComputer(catalog, ref, "sigo computer unlink");
  requireComputerWrite(computer);
  const tag = requireGeneration(generation);
  const command = `sigo computer unlink ${computer.id}`;
  await confirmChange(yes, `Unlink ${computerName(computer)} from your account?`, command);
  const result = await catalog.api.removeEnvironment(computer.id, tag).catch(accountFailure);
  if (result === "link_changed") linkChanged();
  if (result === "unlink_pending")
    throw new CliFailure(
      "failed",
      "The Service is still disconnecting this Computer from the Relay.",
      `${command} --yes`,
    );
  if (computer.local && catalog.link)
    markAccountLinkUnlinked(context.stateDirectory, catalog.link, new Date());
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
