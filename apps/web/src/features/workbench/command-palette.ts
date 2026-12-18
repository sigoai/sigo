import type { TerminalDirectory } from "@sigo/terminals/contract";

import type { Computer } from "./computers.ts";
import { layoutReadable } from "./layout-status.ts";
import { spaceTargetCore, type SpaceTargetFocus } from "./space-target.ts";

// Command palette helpers that are not Palette items (those are projected by their contexts, see palette-items.ts),
// plus the token filter the keyboard settings list uses.

type Directory = TerminalDirectory;

/**
 * Target computer for Cmd+K "New Space": the filtered computer if sidebar is filtered to one, otherwise the local computer (the opened one on Web).
 * Cannot create if that computer has no directory yet or has no core. Shares `resolveSpaceCore` with in-group and sidebar group headers:
 * focused terminal core -> selected Space core -> first core (SIGO-195 review A2, SIGO-197 review).
 */
export function newSpaceTarget(
  visible: readonly Pick<Computer, "local" | "directory" | "status">[],
  filtered: boolean,
  focus?: SpaceTargetFocus,
  selected?: SpaceTargetFocus,
): { directory: Directory; coreId: string } | undefined {
  const computer = filtered ? visible[0] : visible.find(({ local }) => local);
  const directory = computer?.directory;
  const coreId = spaceTargetCore({ directory, focus, selected });
  if (
    !directory ||
    !coreId ||
    !computer ||
    !layoutReadable(
      computer.status,
      directory.cores.find((core) => core.coreId === coreId)?.machine,
    )
  )
    return undefined;
  return { directory, coreId };
}

/** Why Cmd+K "New Space" cannot run: an offline target computer says so instead of the generic reason. */
export function newSpaceUnavailableReason(
  visible: readonly Pick<Computer, "local" | "status">[],
  filtered: boolean,
): string {
  const computer = filtered ? visible[0] : visible.find(({ local }) => local);
  return computer?.status === "offline" ? "Computer offline" : "No available core";
}

export { filterActionRows as filterPaletteRows } from "../keyboard/command-presentation.ts";
