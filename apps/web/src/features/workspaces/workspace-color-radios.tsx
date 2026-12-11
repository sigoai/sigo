import { WORKSPACE_COLORS, type WorkspaceColor } from "@sigo/workspaces/contract";
import type { KeyboardEvent } from "react";

import { cn } from "../../ui/index.ts";

// The four Workspace tile tones as a radio group with roving focus and arrow-key selection, shared by the New Workspace dialog
// (board DeskNewWorkspace) and Workspace settings > General (board DeskWorkspaceGeneral). Accessible names are numbered
// (`Color 1`...) because color words would not survive theme changes.

export const WORKSPACE_SWATCH = {
  "tile-1": "bg-fg-on-tile-1",
  "tile-2": "bg-fg-on-tile-2",
  "tile-3": "bg-fg-on-tile-3",
  "tile-4": "bg-fg-on-tile-4",
} satisfies Record<WorkspaceColor, string>;

function numberedName(_tile: WorkspaceColor, index: number): string {
  return `Color ${index + 1}`;
}

export function WorkspaceColorRadios({
  value,
  onChange,
  disabled = false,
  name = numberedName,
  className,
  ...aria
}: {
  value: WorkspaceColor;
  onChange: (color: WorkspaceColor) => void;
  disabled?: boolean;
  /** Accessible name of each swatch; defaults to `Color N`. */
  name?: (tile: WorkspaceColor, index: number) => string;
  className?: string;
} & ({ "aria-label": string } | { "aria-labelledby": string })) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step || disabled) return;
    event.preventDefault();
    const index = WORKSPACE_COLORS.indexOf(value);
    const next =
      WORKSPACE_COLORS[(index + step + WORKSPACE_COLORS.length) % WORKSPACE_COLORS.length];
    if (!next) return;
    onChange(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-color="${next}"]`)?.focus();
  }
  return (
    <div role="radiogroup" {...aria} className={cn("flex gap-1", className)} onKeyDown={onKeyDown}>
      {WORKSPACE_COLORS.map((tile, index) => {
        const checked = tile === value;
        return (
          <button
            key={tile}
            type="button"
            role="radio"
            data-color={tile}
            aria-checked={checked}
            aria-label={name(tile, index)}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(tile)}
            className={cn(
              "grid size-7 cursor-pointer place-items-center rounded-capsule border-0 p-0 outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-not-allowed",
              checked ? "bg-fill-selected ring-2 ring-line-control ring-inset" : "bg-transparent",
            )}
          >
            <span
              aria-hidden="true"
              className={cn("block size-3.5 rounded-tile", WORKSPACE_SWATCH[tile])}
            />
          </button>
        );
      })}
    </div>
  );
}
