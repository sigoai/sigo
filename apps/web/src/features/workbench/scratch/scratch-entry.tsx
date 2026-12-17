import type { TerminalDirectory } from "@sigo/terminals/contract";
import { Terminal as TerminalIcon } from "lucide-react";
import { createContext, use } from "react";

import { DropdownMenuItem, DropdownMenuShortcut, StatusDot } from "../../../ui/index.ts";
import type { EnvironmentClient } from "../../environment/environment-api.ts";
import {
  resolveProjectedTerminal,
  useEnvironmentTerminal,
} from "../../environment/environment-terminal-store.ts";
import { useEffectiveFocusedRoot } from "../focused-root.ts";
import { useShortcutHint } from "../shortcuts.ts";
import { WindowSceneRole } from "../window-scene.ts";
import { useWorkbench } from "../workbench-context.ts";
import { findCurrentScratchMatch, isScratchForegroundRunning } from "./scratch-entry-model.ts";

import "./scratch-sheet.css";

export interface ScratchEntryAvailability {
  readonly open: boolean;
  readonly canSummon: boolean;
  readonly offline: boolean;
  readonly coreLost: boolean;
}

export interface ScratchEntryContextValue {
  readonly environmentId: string;
  readonly availability: ScratchEntryAvailability;
  readonly directory: TerminalDirectory | undefined;
  readonly knownRoot: { readonly coreId: string; readonly root: string } | null;
  readonly onToggle: () => void;
}

/**
 * Provides the active computer's Scratch entry state directly to tab-bar renderers without
 * prop-drilling through `ComputerSlot` -> `ComputerMain` -> `WorkbenchArea` -> `CoreWorkbenchArea`.
 */
export const ScratchEntryContext = createContext<ScratchEntryContextValue | null>(null);

export function useScratchEntrySlot(menuOpen: boolean) {
  const entry = use(ScratchEntryContext);
  const role = use(WindowSceneRole);
  const { client, environmentId } = useWorkbench();
  const current = role !== "hidden" && entry?.environmentId === environmentId ? entry : null;
  const runningDot = useScratchEntryRunning(current, client, menuOpen);
  return current && { availability: current.availability, onToggle: current.onToggle, runningDot };
}

export function useScratchEntryRunning(
  entry: Pick<ScratchEntryContextValue, "availability" | "directory" | "knownRoot"> | null,
  client: EnvironmentClient | undefined,
  menuOpen: boolean,
): boolean {
  const focusedRoot = useEffectiveFocusedRoot();
  const watchRunning =
    menuOpen &&
    entry &&
    !entry.availability.open &&
    !entry.availability.offline &&
    !entry.availability.coreLost;
  const match = watchRunning
    ? findCurrentScratchMatch({
        directory: entry.directory,
        focusedRoot,
        knownRoot: entry.knownRoot,
      })
    : undefined;
  const liveTerminal = useEnvironmentTerminal(
    client,
    match?.coreId,
    match?.terminal.terminalId,
    match !== undefined,
  );
  const currentScratch = match
    ? resolveProjectedTerminal(client, liveTerminal, match.coreTerminals, match.terminal.terminalId)
    : undefined;
  return isScratchForegroundRunning(currentScratch);
}

export function ScratchEntry({
  availability,
  onToggle,
  runningDot,
}: {
  availability: ScratchEntryAvailability;
  onToggle: () => void;
  runningDot: boolean;
}) {
  const { open, canSummon, offline, coreLost } = availability;
  const hint = useShortcutHint("toggle-scratch");

  const disabled = offline || coreLost || (!open && !canSummon);

  return (
    <DropdownMenuItem
      data-scratch-toggle=""
      disabled={disabled}
      aria-description={runningDot ? "Foreground process active" : undefined}
      onSelect={onToggle}
    >
      <span aria-hidden="true" className="relative grid size-4 flex-none place-items-center">
        <TerminalIcon />
        {runningDot && (
          <StatusDot
            status="active"
            variant="dot"
            data-scratch-running-dot=""
            className="scratch-entry-dot"
          />
        )}
      </span>
      {open ? "Hide Scratch" : "New Scratch Terminal"}
      {offline ? (
        <DropdownMenuShortcut>Computer offline</DropdownMenuShortcut>
      ) : (
        hint && <DropdownMenuShortcut aria-hidden="true">{hint}</DropdownMenuShortcut>
      )}
    </DropdownMenuItem>
  );
}
