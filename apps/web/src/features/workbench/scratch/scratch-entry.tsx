import type { TerminalDirectory } from "@sigo/terminals/contract";
import { Terminal as TerminalIcon } from "lucide-react";
import { createContext, use, useState } from "react";

import { cn, StatusDot } from "../../../ui/index.ts";
import type { EnvironmentClient } from "../../environment/environment-api.ts";
import {
  resolveProjectedTerminal,
  useEnvironmentTerminal,
} from "../../environment/environment-terminal-store.ts";
import { useEffectiveFocusedRoot } from "../focused-root.ts";
import { useShortcutHint } from "../shortcuts.ts";
import { WindowSceneRole } from "../window-scene.ts";
import { useWorkbench } from "../workbench-context.ts";
import {
  findCurrentScratchMatch,
  isScratchForegroundRunning,
  scratchKnownRootKey,
} from "./scratch-entry-model.ts";
import type { ScratchSession } from "./scratch-state.ts";

import "./scratch-sheet.css";

export interface ScratchEntryAvailability {
  readonly open: boolean;
  readonly canSummon: boolean;
  readonly offline: boolean;
  readonly coreLost: boolean;
}

export interface ScratchEntryProps {
  readonly availability: ScratchEntryAvailability;
  readonly client?: EnvironmentClient | undefined;
  readonly directory: TerminalDirectory | undefined;
  readonly session: ScratchSession | null;
  readonly onToggle: () => void;
}

export interface ScratchEntryContextValue extends Omit<ScratchEntryProps, "client"> {
  readonly environmentId: string;
}

/**
 * Provides the active computer's Scratch entry state directly to tab-bar renderers without
 * prop-drilling through `ComputerSlot` -> `ComputerMain` -> `WorkbenchArea` -> `CoreWorkbenchArea`.
 */
export const ScratchEntryContext = createContext<ScratchEntryContextValue | null>(null);

/**
 * Tab-strip Scratch entry slot that mounts `ScratchEntry` only in the foreground window scene
 * matching the currently shown computer.
 */
export function ScratchEntrySlot() {
  const entry = use(ScratchEntryContext);
  const role = use(WindowSceneRole);
  const { client, environmentId } = useWorkbench();
  if (!entry || role === "hidden" || entry.environmentId !== environmentId) return null;
  return (
    <ScratchEntry
      availability={entry.availability}
      client={client}
      directory={entry.directory}
      session={entry.session}
      onToggle={entry.onToggle}
    />
  );
}

/**
 * Tab-strip Scratch entry button (Decision 0113, ScratchTerminal board):
 * terminal icon + shortcut hint chip at the right end of the tab strip.
 * Pressed while Scratch is open, cut-out active dot while hidden with a foreground command,
 * dimmed and disabled with "Computer offline" tooltip when the computer is offline.
 */
export function ScratchEntry({
  availability,
  client,
  directory,
  session,
  onToggle,
}: ScratchEntryProps) {
  const { open, canSummon, offline, coreLost } = availability;
  const focusedRoot = useEffectiveFocusedRoot();
  const hint = useShortcutHint("toggle-scratch");
  const focusKey = scratchKnownRootKey(focusedRoot);
  const [knownRoots, setKnownRoots] = useState<Readonly<Record<string, string>>>({});
  if (
    session &&
    focusKey &&
    focusedRoot &&
    session.reference.environmentId === focusedRoot.environmentId &&
    session.reference.coreId === focusedRoot.coreId &&
    knownRoots[focusKey] !== session.root
  ) {
    setKnownRoots((current) => ({ ...current, [focusKey]: session.root }));
  }

  const knownRoot =
    focusKey && focusedRoot && knownRoots[focusKey]
      ? { coreId: focusedRoot.coreId, root: knownRoots[focusKey] }
      : null;
  const watchRunning = !open && !offline && !coreLost;
  const match = watchRunning
    ? findCurrentScratchMatch({ directory, focusedRoot, knownRoot })
    : undefined;
  const liveTerminal = useEnvironmentTerminal(
    client,
    match?.coreId,
    match?.terminal.address,
    watchRunning && match !== undefined,
  );
  const currentScratch = match
    ? resolveProjectedTerminal(client, liveTerminal, match.coreTerminals, match.terminal.address)
    : undefined;
  const runningDot = isScratchForegroundRunning(currentScratch);

  const isDisabled = offline || coreLost || (!open && !canSummon);
  const label = offline ? "Scratch, Computer offline" : "Scratch";
  const title = offline
    ? "Computer offline"
    : open
      ? hint
        ? `Hide Scratch ${hint}`
        : "Hide Scratch"
      : hint
        ? `Scratch ${hint}`
        : "Scratch";

  return (
    <div data-slot="scratch-entry" className="flex flex-none items-center">
      <button
        type="button"
        data-scratch-toggle=""
        data-running={runningDot ? "true" : undefined}
        aria-label={label}
        aria-pressed={open}
        aria-disabled={isDisabled || undefined}
        disabled={isDisabled}
        title={title}
        onClick={onToggle}
        className={cn(
          "inline-flex h-7 flex-none items-center gap-1.5 rounded-capsule border-0 px-2.5 text-label transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
          open ? "bg-fill-selected text-fg" : "bg-transparent text-fg-muted",
          !isDisabled && "cursor-pointer hover:bg-fill-hover hover:text-fg",
          offline && "cursor-not-allowed opacity-50",
          !offline && isDisabled && !coreLost && "cursor-default opacity-50",
        )}
      >
        <span aria-hidden="true" className="relative grid size-4 flex-none place-items-center">
          <TerminalIcon className="size-3.75" />
          {runningDot && (
            <StatusDot
              status="active"
              variant="dot"
              data-scratch-running-dot=""
              className="scratch-entry-dot"
            />
          )}
        </span>
        {hint && (
          <kbd className="inline-flex h-4.5 flex-none items-center rounded-capsule bg-fill-regular px-1.75 font-sans text-caption text-fg-subtle">
            {hint}
          </kbd>
        )}
      </button>
    </div>
  );
}
