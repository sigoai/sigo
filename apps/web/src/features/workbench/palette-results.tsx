import {
  scopeLabel,
  type CommandPlatform,
  type ItemAction,
  type PaletteHome,
  type PaletteItem,
  type PaletteResult,
  type PaletteSectionGroup,
  type Scope,
} from "@sigo/commands";

import { Button, CommandEmpty, CommandGroup } from "../../ui/index.ts";
import { actionPanelChord, chordLabel } from "./palette-chords.ts";
import type { ComputerPaletteSource } from "./palette-items.ts";
import { PaletteResultRow } from "./palette-result-row.tsx";
import { WORKBENCH_COMMANDS } from "./workbench-commands.ts";

// Result rendering of the Command palette (DeskPalette `empty`, `results`, `spaces`, `spaces-switching`, `inside`): the
// list groups and the footer hints. The palette decides what is shown; these components only lay it out.

/** The rows below the query: the empty palette's groups, a Space's tab sections, or one Results group. */
export function PaletteResultGroups({
  home,
  inside,
  results,
  scope,
  query,
  selected,
  switchHint,
  bot,
  onChoose,
  onPointerIntent,
}: {
  home: PaletteHome | undefined;
  inside: readonly PaletteSectionGroup[] | undefined;
  results: readonly PaletteResult[];
  scope: Scope | undefined;
  query: string;
  /** Selected row id. */
  selected: string;
  /** Quick switch hint on the selected row while quick switch is armed. */
  switchHint: string | undefined;
  bot: ComputerPaletteSource["bot"];
  onChoose: (result: PaletteResult) => void;
  onPointerIntent?: (result: PaletteResult) => void;
}) {
  return (
    <>
      {!home && <CommandEmpty>No results found</CommandEmpty>}
      {home?.groups.map((group) => (
        <CommandGroup key={group.label} heading={group.label}>
          {group.results.map((result) => (
            <PaletteResultRow
              key={result.id}
              result={result}
              bot={botOf(result, bot)}
              onSelect={() => onChoose(result)}
              onPointerEnter={() => onPointerIntent?.(result)}
            />
          ))}
        </CommandGroup>
      ))}
      {inside?.map((group) => (
        <CommandGroup key={group.label} heading={group.label}>
          {group.results.map((result, index) => (
            <PaletteResultRow
              key={result.id}
              result={index === 0 ? withShortcut(result, group.shortcut) : result}
              showKind={false}
              onSelect={() => onChoose(result)}
              onPointerEnter={() => onPointerIntent?.(result)}
            />
          ))}
        </CommandGroup>
      ))}
      {!home && !inside && results.length > 0 && (
        <CommandGroup heading={scope ? scopeLabel(scope) : query.trim() ? "Results" : undefined}>
          {results.map((result) => (
            <PaletteResultRow
              key={result.id}
              result={result}
              showKind={scope?.kind !== "items"}
              switchHint={result.id === selected ? switchHint : undefined}
              bot={botOf(result, bot)}
              onSelect={() => onChoose(result)}
              onPointerEnter={() => onPointerIntent?.(result)}
            />
          ))}
        </CommandGroup>
      )}
    </>
  );
}

/** Footer hints: only keys that work in the current state (ADR-0065), and the Keyboard shortcuts entry. */
export function PaletteFooter({
  platform,
  switching,
  spacesHint,
  actionsOpen,
  selectedItem,
  alternate,
  escape,
  onKeyboardShortcuts,
}: {
  platform: CommandPlatform;
  /** Quick switch is armed (DeskPalette `spaces-switching`). */
  switching: boolean;
  spacesHint: string | undefined;
  actionsOpen: boolean;
  selectedItem: PaletteItem | undefined;
  /** The selected item's alternate open, when it has one now. */
  alternate: ItemAction | undefined;
  /** What `Esc` does now. */
  escape: string;
  onKeyboardShortcuts: () => void;
}) {
  const isLabel = selectedItem?.ref.kind === "label";
  const primaryTitle = isLabel
    ? WORKBENCH_COMMANDS.get(selectedItem.primaryCommand)?.title
    : "Open";
  return (
    <div
      data-slot="palette-footer"
      className="flex h-9.5 items-center gap-4 border-t border-line-hair px-5 text-caption text-fg-subtle"
    >
      {switching ? (
        <>
          <span>{spacesHint} Next</span>
          <span>Release ⌘ Open</span>
        </>
      ) : (
        <span>↑↓ Select</span>
      )}
      {switching ? null : actionsOpen ? (
        <span>↵ Choose</span>
      ) : (
        <>
          {selectedItem && (
            <span>
              ↵ <span>{primaryTitle}</span>
            </span>
          )}
          {alternate && (
            <span>
              {chordLabel(alternate.bindings[platform][0] ?? "", platform)} {alternate.title}
            </span>
          )}
          {selectedItem && !isLabel && (
            <span>{chordLabel(actionPanelChord(platform), platform)} Actions</span>
          )}
        </>
      )}
      <span className="flex-1" />
      <Button
        type="button"
        size="small"
        variant="ghost"
        className="h-6 px-2 text-caption text-fg-subtle hover:text-fg"
        onKeyDown={(event) => {
          if (event.key === "Enter") event.stopPropagation();
        }}
        onClick={onKeyboardShortcuts}
      >
        Keyboard shortcuts
      </Button>
      <span>{switching ? "esc Cancel" : escape}</span>
    </div>
  );
}

/** Scope chip left of the query (DeskPalette `spaces`, `inside`); removing it goes back one Scope. */
export function ScopeChip({
  label,
  inside,
  onRemove,
}: {
  label: string;
  /** The chip names a Space the palette went inside: removing it leaves that Space. */
  inside: boolean;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={inside ? `Leave ${label}` : `Remove ${label} scope`}
      data-slot="palette-scope-chip"
      tabIndex={-1}
      onClick={onRemove}
      className="flex h-6.5 flex-none items-center rounded-capsule bg-fill-selected px-2.5 text-body font-medium text-fg"
    >
      {label}
    </button>
  );
}

function botOf(result: PaletteResult, lookup: ComputerPaletteSource["bot"]) {
  const { ref } = result.item;
  return ref.kind === "bot" ? lookup(ref.environmentId, ref.botId) : undefined;
}

/** The first row of a tab section shows the tab's shortcut (DeskPalette `inside`: `⌘1` on Tab 1). */
function withShortcut(
  result: PaletteResult,
  shortcut: readonly string[] | undefined,
): PaletteResult {
  if (!shortcut) return result;
  const { item } = result;
  return { ...result, item: { ...item, accessories: { ...item.accessories, shortcut } } };
}
