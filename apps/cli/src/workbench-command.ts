import { officialWebOriginForService } from "@sigo/accounts/contract";
import {
  computerBrowserPath,
  spaceBrowserSearch,
  terminalBrowserPath,
} from "@sigo/environment/contract";

import type { CliContext } from "./context.ts";
import { openInBrowser, readLocalWorkbenchUrl } from "./local.ts";
import { CliFailure } from "./output.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import { openResourceWeb, type WebFlags } from "./resource-web.ts";
import { table } from "./table.ts";
import {
  readWorkbenchCatalog,
  requestWorkbench,
  requireWorkbenchReference,
  unavailableWorkbench,
  type CatalogIssue,
} from "./workbench-catalog.ts";

type ListFlags = { computer: string | undefined };

function safeText(text: string): string {
  return text.replaceAll(referenceControlCharacters, " ");
}

function reportIssues(context: CliContext, issues: readonly CatalogIssue[]): void {
  if (context.output.json) return;
  for (const { computerName, targetId, error } of issues) {
    const label = [computerName, targetId].filter(Boolean).join(" / ");
    context.output.progress(safeText(`${label ? `${label}: ` : ""}${error.message} ${error.next}`));
  }
}

export async function listTerminals(context: CliContext, { computer }: ListFlags): Promise<void> {
  const { terminalRows: terminals, issues } = await readWorkbenchCatalog(context, {
    computer,
    command: "sigo terminal list",
  });
  reportIssues(context, issues);
  const rows = terminals.map((terminal) => [
    safeText(terminal.title),
    safeText(terminal.computer),
    safeText(terminal.target ?? ""),
    terminal.state === "live" ? "Live" : "Exited",
    terminal.selector,
  ]);
  await context.output.result(
    { type: "terminal_list", terminals, issues },
    rows.length
      ? [
          ...table([["Title", "Computer", "Remote machine", "State", "Reference"], ...rows]),
          "",
          "Use sigo terminal view <reference> to read a screen.",
        ].join("\n")
      : "No Terminals found.",
    true,
  );
}

export async function viewTerminal(
  context: CliContext,
  { web }: WebFlags,
  selector?: string,
): Promise<void> {
  const command = "sigo terminal view";
  const catalog = await readWorkbenchCatalog(context, { selector, kind: "pane", command });
  const { computerId, targetId, terminalAddress } = await requireWorkbenchReference(
    catalog,
    "pane",
    selector,
    command,
  );
  const terminal = catalog.terminalRows.find(
    (row) =>
      row.computerId === computerId && row.targetId === targetId && row.address === terminalAddress,
  );
  if (!targetId || !terminalAddress || !terminal)
    throw unavailableWorkbench({ kind: "unavailable", reason: "terminal_unavailable" });
  const reference = { environmentId: computerId, coreId: targetId, address: terminalAddress };
  if (web)
    return openResourceWeb(context, {
      path: terminalBrowserPath(reference),
      service: catalog.account?.service,
      localOwner: catalog.computers.some(
        (computer) => computer.id === computerId && computer.local,
      ),
    });
  const reply = await requestWorkbench(context, catalog, computerId, {
    kind: "screen",
    reference,
  });
  if (reply.kind === "unavailable") throw unavailableWorkbench(reply);
  if (reply.kind !== "screen") throw new Error("Unexpected Computer screen reply.");
  await context.output.exact({ type: "terminal_view", terminal, text: reply.text }, reply.text);
}

export async function listSpaces(context: CliContext, { computer }: ListFlags): Promise<void> {
  const { spaceRows: spaces, issues } = await readWorkbenchCatalog(context, {
    computer,
    kind: "space",
    command: "sigo space list",
  });
  reportIssues(context, issues);
  const rows = spaces.map((space) => [
    safeText(space.name),
    safeText(space.computer),
    safeText(space.target ?? ""),
    space.selector,
  ]);
  await context.output.result(
    { type: "space_list", spaces, issues },
    rows.length
      ? [
          ...table([["Space", "Computer", "Remote machine", "Reference"], ...rows]),
          "",
          "Use sigo space open <reference> to open a Space.",
        ].join("\n")
      : "No Spaces found.",
    true,
  );
}

export async function openSpace(
  context: CliContext,
  { print, web }: { print: boolean } & WebFlags,
  selector?: string,
): Promise<void> {
  const command = "sigo space open";
  if (web && print)
    throw new CliFailure("usage", "Choose either --web or --print.", "sigo space open --help");
  const catalog = await readWorkbenchCatalog(context, { selector, kind: "space", command });
  const { computerId, targetId, spaceId } = await requireWorkbenchReference(
    catalog,
    "space",
    selector,
    command,
  );
  const space = catalog.spaceRows.find(
    (row) => row.computerId === computerId && row.targetId === targetId && row.id === spaceId,
  );
  if (!space || !targetId || !spaceId)
    throw new CliFailure("failed", "The selected Space is unavailable.", "sigo space list");
  const local = catalog.computers.some((computer) => computer.id === computerId && computer.local);
  const service = catalog.account?.service;
  const path = computerBrowserPath(computerId);
  const search = spaceBrowserSearch(targetId, spaceId);
  if (web) return openResourceWeb(context, { path, search, service, localOwner: local });
  const officialOrigin = !local && service && officialWebOriginForService(service.origin);
  const origin =
    officialOrigin || (await readLocalWorkbenchUrl(context.stateDirectory, { owner: local }));
  const url = new URL(origin);
  url.pathname = path;
  for (const [key, value] of Object.entries(search)) url.searchParams.set(key, value);
  if (!local && service) url.searchParams.set("service", service.origin);
  await context.output.result({ type: "space_open", space, url: url.href }, url.href);
  if (!print) openInBrowser(url);
}
