import { matchText, type CommandPlatform, type ItemAction } from "@sigo/commands";
import { useState, type KeyboardEvent } from "react";

import {
  Command,
  CommandEmpty,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "../../ui/index.ts";
import { actionPanelChord, chordLabels, pressMatchesChord } from "./palette-chords.ts";

// Action panel of the selected Palette item (DeskPalette `actions`, decision 0130): a floating panel above the footer
// at the right, titled with the item's name, listing its Commands with their shortcuts and `Search actions` below.
// Unavailable Commands stay listed with their reason. The Results list stays visible behind it.

export function PaletteActionPanel({
  title,
  actions,
  platform,
  onRun,
  onClose,
}: {
  title: string;
  actions: readonly ItemAction[];
  platform: CommandPlatform;
  /** Runs an action; the caller checks availability again before running. */
  onRun: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const shown = query.trim()
    ? actions.filter((action) => matchText(query, action.title) !== null)
    : actions;

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (pressMatchesChord(actionPanelChord(platform), event)) {
      event.preventDefault();
      onClose();
      return;
    }
    // Chords other than plain Enter run their action directly, as the row's shortcut says.
    const chorded = actions.find(
      ({ bindings, availability }) =>
        availability.available &&
        bindings[platform].some((chord) => chord !== "Enter" && pressMatchesChord(chord, event)),
    );
    if (!chorded) return;
    event.preventDefault();
    onRun(chorded.id);
  }

  return (
    <section
      aria-label={`Actions for ${title}`}
      data-slot="palette-actions"
      className="ring-hairline absolute right-3 bottom-12.5 z-10 w-75 overflow-hidden rounded-card bg-surface-popover shadow-overlay ring-line-hair"
    >
      <Command
        shouldFilter={false}
        label={`Actions for ${title}`}
        onKeyDown={keyDown}
        className="rounded-none bg-transparent"
      >
        <div className="truncate px-3.5 pt-2.5 pb-1.5 text-label font-semibold text-fg-subtle">
          {title}
        </div>
        <CommandList className="max-h-72 px-1.5 pt-0 pb-1.5">
          <CommandEmpty className="px-2 py-2 text-left text-body text-fg-muted">
            No actions found
          </CommandEmpty>
          {shown.map((action) => (
            <CommandItem
              key={action.id}
              value={action.id}
              disabled={!action.availability.available}
              onSelect={() => onRun(action.id)}
              className="min-h-8.5 gap-2.5 px-2 py-1 text-body font-normal data-[disabled=true]:opacity-100"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span
                  data-slot="action-title"
                  className="truncate group-data-[disabled=true]:text-fg-disabled"
                >
                  {action.title}
                </span>
                {!action.availability.available && (
                  <span data-slot="action-reason" className="truncate text-label text-fg-subtle">
                    {action.availability.reason}
                  </span>
                )}
              </span>
              {chordLabels(action.bindings, platform).map((label) => (
                <CommandShortcut key={label} className="ml-0">
                  {label}
                </CommandShortcut>
              ))}
            </CommandItem>
          ))}
        </CommandList>
        <div className="flex h-10 items-center border-t border-line-hair px-3.5">
          {/* A plain field: cmdk's root handles arrow keys and Enter for any field inside it. */}
          <input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search actions"
            aria-label="Search actions"
            autoFocus
            className="w-full bg-transparent text-body text-fg outline-hidden placeholder:text-fg-subtle"
          />
        </div>
      </Command>
    </section>
  );
}
