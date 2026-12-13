import type { CliWorkbenchCatalog } from "@sigo/host-daemon/protocol-client";

import type { ComputerCatalog } from "./computers.ts";
import { CliFailure } from "./output.ts";
import { referenceSelector, type ReferenceComputer } from "./reference.ts";
import type { WorkbenchCatalog } from "./workbench-catalog.ts";

export interface ComputerEntry {
  id: string;
  name: string;
  local: boolean;
  entry?: ComputerCatalog["entries"][number];
  snapshot?: CliWorkbenchCatalog;
}

export function projectCatalog(
  result: WorkbenchCatalog,
  computer: ComputerEntry,
  kind: "pane" | "space" | undefined,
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
