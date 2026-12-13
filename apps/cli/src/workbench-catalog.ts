import { existsSync } from "node:fs";
import { join } from "node:path";

import { environmentHello } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { loadAccountLink, loadEnvironmentId } from "@sigo/environment/server";
import {
  NativeWorkbenchUnavailable,
  requestNativeOwnerWorkbench,
  type CliWorkbenchCatalog,
  type CliWorkbenchOperation,
  type CliWorkbenchReply,
} from "@sigo/host-daemon/protocol-client";

import cli from "../package.json" with { type: "json" };
import { computerCatalog, remoteComputer, type ComputerCatalog } from "./computers.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { readReferenceContext, requireReference } from "./reference-command.ts";
import { parseReference, referencePart } from "./reference-grammar.ts";
import {
  referenceSelector,
  resolveReference,
  type ReferenceComputer,
  type ReferenceLocation,
} from "./reference.ts";
import { updateOlderLocalDaemon } from "./update-command.ts";
import type { SpaceRow, TerminalRow } from "./workbench-output.ts";

interface CatalogOptions {
  computer?: string | undefined;
  selector?: string | undefined;
  kind?: "pane" | "space";
  command: string;
  prepareRemote?: (
    account: ComputerCatalog,
    entry: ComputerCatalog["entries"][number],
    read: (signal?: AbortSignal, requireTerminal?: boolean) => Promise<CliWorkbenchCatalog>,
  ) => Promise<CliWorkbenchCatalog>;
}

interface ComputerEntry {
  id: string;
  name: string;
  local: boolean;
  entry?: ComputerCatalog["entries"][number];
  snapshot?: CliWorkbenchCatalog;
}

export interface CatalogIssue {
  computerId: string | null;
  computerName: string | null;
  targetId: string | null;
  error: CliFailure["error"];
}

export interface WorkbenchCatalog {
  catalog: ReferenceComputer[];
  computers: ComputerEntry[];
  referenceContext: Awaited<ReturnType<typeof readReferenceContext>>;
  account: ComputerCatalog | undefined;
  terminalRows: TerminalRow[];
  spaceRows: SpaceRow[];
  issues: CatalogIssue[];
}

function failure(error: unknown): CliFailure {
  if (error instanceof CliFailure) return error;
  return new CliFailure("failed", "Could not read the selected Computer.", "sigo status");
}

async function ownerWorkbench(context: CliContext, operation: CliWorkbenchOperation) {
  if (operation.kind === "catalog") await updateOlderLocalDaemon(context);
  try {
    return await requestNativeOwnerWorkbench(
      context.stateDirectory,
      environmentHello(context.runtime.release?.version ?? cli.version),
      operation,
      AbortSignal.timeout(12_000),
    );
  } catch (error: unknown) {
    if (error instanceof NativeWorkbenchUnavailable || error instanceof EnvironmentUpdateRequired)
      throw new CliFailure(
        "failed",
        "The local Computer service and this Sigo CLI could not negotiate Terminal and Space access.",
        error instanceof EnvironmentUpdateRequired && error.action === "update_client"
          ? "sigo update"
          : "Update Sigo and restart the local Computer service.",
      );
    throw new CliFailure(
      "computer_offline",
      "Could not reach the Computer service.",
      "sigo daemon run",
    );
  }
}

export async function requestWorkbench(
  context: CliContext,
  { account, computers }: WorkbenchCatalog,
  computerId: string,
  operation: CliWorkbenchOperation,
  signal?: AbortSignal,
): Promise<CliWorkbenchReply> {
  const computer = computers.find(({ id }) => id === computerId);
  if (computer?.local) return ownerWorkbench(context, operation);
  if (!computer?.entry || !account)
    throw new CliFailure("sign_in_required", "Sign in to reach another Computer.", "sigo login");
  if (!signal && !computer.entry.computer.online)
    throw new CliFailure(
      "computer_offline",
      "The selected Computer is offline.",
      "sigo computer list",
    );
  const reply = await remoteComputer(
    context,
    account,
    computer.entry,
    { action: "workbench", operation },
    signal,
  );
  if (reply.kind !== "workbench") throw new Error("Unexpected Computer workbench reply.");
  return reply.data;
}

export function unavailableWorkbench(
  reply: Extract<CliWorkbenchReply, { kind: "unavailable" }>,
): CliFailure {
  return reply.reason === "core_unavailable"
    ? new CliFailure("computer_offline", "The selected core is unavailable.", "sigo status")
    : new CliFailure("failed", "The selected Terminal is unavailable.", "sigo terminal list");
}

function projectCatalog(
  result: WorkbenchCatalog,
  computer: ComputerEntry,
  kind: CatalogOptions["kind"],
) {
  const targets: ReferenceComputer["targets"][number][] = [];
  const entries = computer.snapshot?.targets ?? [];
  const defaultTarget = entries.find(({ name }) => name === undefined);
  for (const target of entries) {
    const scope = { computerId: computer.id, targetId: target.id };
    const placement = new Map<string, string>();
    const spaces: ReferenceComputer["targets"][number]["spaces"][number][] = [];
    for (const space of target.spaces) {
      spaces.push({
        id: space.id,
        ...(space.name !== undefined && { name: space.name }),
        ...(space.checkoutDirectory !== undefined && {
          checkoutDirectory: space.checkoutDirectory,
        }),
        tabs: space.tabs.map(({ id, name, panes }) => ({
          id,
          ...(name !== undefined && { name }),
          panes: panes.map((pane) => {
            const { terminalAddress, id: paneId } = pane;
            if (!placement.has(terminalAddress)) {
              placement.set(
                terminalAddress,
                referenceSelector({ ...scope, spaceId: space.id, tabId: id, paneId }),
              );
            }
            return {
              id: paneId,
              terminalAddress,
              ...(pane.name !== undefined && { name: pane.name }),
            };
          }),
        })),
      });
      result.spaceRows.push({
        ...scope,
        id: space.id,
        name: space.name ?? space.id,
        selector: referenceSelector({ ...scope, spaceId: space.id }),
        computer: computer.name,
        target: target.name ?? null,
      });
    }
    const spaceIds = new Set(spaces.map(({ id }) => id));
    let unplacedId = "unplaced";
    while (spaceIds.has(unplacedId)) unplacedId += "-";
    const unplaced: { id: string; terminalAddress: string; name: string }[] = [];
    for (const terminal of target.terminals) {
      const placed = placement.get(terminal.address);
      if (!placed)
        unplaced.push({
          id: terminal.address,
          terminalAddress: terminal.address,
          name: terminal.name,
        });
      result.terminalRows.push({
        ...scope,
        ...terminal,
        selector:
          placed ??
          referenceSelector({
            ...scope,
            spaceId: unplacedId,
            tabId: "terminals",
            paneId: terminal.address,
          }),
        computer: computer.name,
        target: target.name ?? null,
      });
    }
    if (kind !== "space" && unplaced.length) {
      spaces.push({
        id: unplacedId,
        name: "Unplaced Terminals",
        tabs: [{ id: "terminals", panes: unplaced }],
      });
    }
    if (target.status !== "ready") {
      result.issues.push({
        computerId: computer.id,
        computerName: computer.name,
        targetId: target.id,
        error:
          target.status === "offline"
            ? new CliFailure("computer_offline", "The selected core is offline.", "sigo status")
                .error
            : new CliFailure(
                "failed",
                "The selected core's Space layout is unavailable.",
                "sigo space list",
              ).error,
      });
    }
    targets.push({
      id: target.id,
      default: target === defaultTarget,
      ...(target.name !== undefined && { name: target.name }),
      ...(computer.local && target.socketPath && { socketPath: target.socketPath }),
      spaces,
    });
  }
  result.catalog.push({ id: computer.id, name: computer.name, targets });
}

export async function readWorkbenchCatalog(
  context: CliContext,
  options: CatalogOptions,
): Promise<WorkbenchCatalog> {
  const { command, kind, selector } = options;
  const grammar = options.computer !== undefined ? "computer" : kind;
  const reference = options.computer ?? selector;
  const parts = grammar && reference !== undefined ? parseReference(reference, grammar) : undefined;
  if (grammar && reference !== undefined && !parts)
    await requireReference({ kind: grammar, catalog: [], selector: reference, command });
  const computerPart = parts?.computer;
  const hasState = existsSync(join(context.stateDirectory, "environment.sqlite"));
  const localId = hasState ? loadEnvironmentId(context.stateDirectory) : undefined;
  const link = hasState ? loadAccountLink(context.stateDirectory) : undefined;
  const [local, account, referenceContext] = await Promise.all([
    ownerWorkbench(context, { kind: "catalog" }).catch(failure),
    computerPart || (link && !link.unlinkedAt)
      ? computerCatalog(context).catch(failure)
      : undefined,
    readReferenceContext(),
  ]);
  const computers: ComputerEntry[] = [];
  if (local instanceof CliFailure || local.kind !== "catalog") {
    if (localId) computers.push({ id: localId, name: "This computer", local: true });
  } else {
    computers.push({ id: local.environmentId, name: local.name, local: true, snapshot: local });
  }

  const accountData = account instanceof CliFailure ? undefined : account;
  for (const entry of accountData?.entries ?? []) {
    const computer = entry.computer;
    const known = computers.find(({ id }) => id === computer.id);
    if (known) known.name = computer.name;
    else computers.push({ id: computer.id, name: computer.name, local: computer.local, entry });
  }

  const result: WorkbenchCatalog = {
    catalog: [],
    computers,
    referenceContext,
    account: accountData,
    terminalRows: [],
    spaceRows: [],
    issues: [],
  };
  if (computerPart !== undefined) {
    const ref = options.computer ?? referencePart(computerPart, /[%:/]/gu);
    const request = {
      kind: "computer",
      catalog: computers.map(({ id, name }) => ({ id, name, targets: [] })),
      selector: ref,
      command,
    } as const;
    if (account instanceof CliFailure && resolveReference(request).kind === "unmatched")
      throw account;
    const { computerId } = await requireReference(request);
    result.computers = computers.filter(({ id }) => id === computerId);
  } else if (account instanceof CliFailure && (link || account.error.code !== "sign_in_required")) {
    result.issues.push({
      computerId: null,
      computerName: null,
      targetId: null,
      error: account.error,
    });
  }

  await Promise.all(
    result.computers.map(async (computer) => {
      const { id, name, local: isLocal } = computer;
      try {
        const read = async (signal?: AbortSignal, requireTerminal = false) => {
          const reply = isLocal
            ? local
            : await requestWorkbench(context, result, id, { kind: "catalog" }, signal);
          if (reply instanceof CliFailure) throw reply;
          if (reply.kind === "unavailable") throw unavailableWorkbench(reply);
          if (reply.kind !== "catalog" || reply.environmentId !== id)
            throw new Error("Unexpected Computer catalog reply.");
          if (requireTerminal && !usableAttachmentCatalog(result, computer, reply, options))
            throw unavailableWorkbench({ kind: "unavailable", reason: "core_unavailable" });
          return reply;
        };
        const snapshot =
          computerPart &&
          !isLocal &&
          !(local instanceof CliFailure) &&
          accountData &&
          computer.entry &&
          options.prepareRemote
            ? await options.prepareRemote(accountData, computer.entry, read)
            : await read();
        computer.snapshot = snapshot;
      } catch (error: unknown) {
        const unavailable = failure(error);
        if (computerPart !== undefined) throw unavailable;
        result.issues.push({
          computerId: id,
          computerName: name,
          targetId: null,
          error: unavailable.error,
        });
      }
    }),
  );
  if (!result.computers.some(({ snapshot }) => snapshot)) {
    const issue = result.issues[0]?.error;
    if (issue) throw new CliFailure(issue.code, issue.message, issue.next);
    if (local instanceof CliFailure) throw local;
    if (local.kind === "unavailable") throw unavailableWorkbench(local);
  }
  for (const computer of result.computers) projectCatalog(result, computer, kind);
  return result;
}

function usableAttachmentCatalog(
  result: WorkbenchCatalog,
  computer: ComputerEntry,
  snapshot: CliWorkbenchCatalog,
  { selector }: CatalogOptions,
): boolean {
  const projected = { ...result, catalog: [], terminalRows: [], spaceRows: [], issues: [] };
  projectCatalog(projected, { ...computer, snapshot }, "pane");
  const selection = resolveReference({
    kind: "pane",
    catalog: projected.catalog,
    ...(selector !== undefined && { selector }),
    context: result.referenceContext,
  });
  if (selection.kind !== "resolved")
    return (
      selection.kind === "ambiguous" ||
      (selection.kind === "missing" && selection.candidates.length > 0)
    );
  return snapshot.targets.some(
    ({ id, status, terminals }) =>
      id === selection.location.targetId &&
      status === "ready" &&
      terminals.some(({ address }) => address === selection.location.terminalAddress),
  );
}

export async function requireWorkbenchReference(
  catalog: WorkbenchCatalog,
  kind: "pane" | "space",
  selector: string | undefined,
  command: string,
  missingTerminalIsUnavailable = false,
): Promise<ReferenceLocation> {
  const request = {
    kind,
    catalog: catalog.catalog,
    ...(selector !== undefined && { selector }),
    context: catalog.referenceContext,
    command,
  };
  const result = resolveReference(request);
  if (result.kind === "resolved") return result.location;
  if (result.kind === "unmatched" && catalog.computers.length === 1) {
    const snapshot = catalog.computers[0]?.snapshot;
    const target = selector === undefined ? undefined : parseReference(selector, kind)?.target;
    const targetCatalog = catalog.catalog[0]?.targets;
    const resolution =
      target && targetCatalog
        ? resolveReference({
            kind: "target",
            catalog: catalog.catalog,
            selector: referencePart(target, /[%:/]/gu),
          })
        : undefined;
    const targetId = target
      ? resolution?.kind === "resolved"
        ? resolution.location.targetId
        : undefined
      : snapshot?.targets.find(({ name }) => name === undefined)?.id;
    const issue = catalog.issues.find((entry) => entry.targetId === targetId)?.error;
    if (issue) throw new CliFailure(issue.code, issue.message, issue.next, issue.requestId);
  }
  if (missingTerminalIsUnavailable && result.kind === "unmatched" && result.resource !== "computer")
    throw unavailableWorkbench({ kind: "unavailable", reason: "terminal_unavailable" });
  return requireReference(request);
}
