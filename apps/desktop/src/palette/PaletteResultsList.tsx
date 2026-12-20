import { type Accessor, cleanup, effect, keymap, signal, Text, View } from "nsh";
import { Input } from "nsh/base";

import { Icon, List } from "../ui/index.ts";
import type { QuickSwitchPhase } from "./palette-model.ts";
import type { PaletteListEntry, PaletteResultRowVm, PaletteScopeChipVm } from "./palette-types.ts";
import { PaletteRow } from "./PaletteRow.tsx";

export interface PaletteHeaderProps {
  readonly chips: Accessor<readonly PaletteScopeChipVm[]>;
  readonly query: Accessor<string>;
  readonly placeholder: Accessor<string>;
  readonly onPopScope: () => void;
  readonly onQueryChange: (value: string) => void;
  readonly onMoveSelection: (delta: number) => void;
  readonly onSubmit: () => void;
  readonly onEscape: () => void;
  readonly onBackspaceEmpty: () => void;
}

/**
 * 60px Command palette search bar with 20px vector search icon, dynamic Scope pills, and input
 * (`DeskPalette.dc.html`).
 */
export function PaletteHeader(props: PaletteHeaderProps) {
  const searchFocused = signal(false);

  effect(() => {
    if (!searchFocused()) return;
    // The native field editor keeps arrow keys out of the dialog's KeyDown handler.
    const options = {
      when: "always",
      repeat: true,
      forFocus: true,
    } as const;
    const unbindDown = keymap.bind("down", () => props.onMoveSelection(1), options);
    const unbindUp = keymap.bind("up", () => props.onMoveSelection(-1), options);
    // AppKit drops field-editor focus on Escape unless NSH consumes it first.
    const unbindEscape = keymap.bind("escape", props.onEscape, {
      when: "always",
      forFocus: true,
    });
    cleanup(() => {
      unbindDown();
      unbindUp();
      unbindEscape();
    });
  });

  return (
    <View
      testID="command-palette-header"
      class="h-[60px] flex-row items-center gap-2.5 pl-5 pr-4 border-b border-line-hair select-none"
    >
      <View class="w-5 h-5 shrink-0 items-center justify-center">
        <Icon name="search" size="lg" tone="subtle" />
      </View>

      <Each of={props.chips()} key={(chip) => chip.key}>
        {(chip) => (
          <View
            testID={`palette-chip-${chip().label}`}
            role="button"
            accessibilityLabel={chip().aria}
            class="h-[26px] shrink-0 px-2.5 rounded-(--radius-capsule) bg-fill-selected items-center justify-center cursor-default"
            onPress={props.onPopScope}
          >
            <Text class="text-(--text-body) font-medium text-fg">{chip().label}</Text>
          </View>
        )}
      </Each>

      <View class="flex-1 min-w-0">
        <Input
          testID="command-palette-input"
          value={props.query()}
          placeholder={props.placeholder()}
          accessibilityLabel="Search"
          autoFocus
          class="text-(--text-title-lg) text-fg placeholder:text-fg-subtle"
          onChange={({ value }) => props.onQueryChange(value)}
          onFocus={() => searchFocused.set(true)}
          onBlur={() => searchFocused.set(false)}
          onSubmit={props.onSubmit}
          onKeyPress={({ key }) => {
            if (key === "Backspace" && props.query().length === 0) {
              props.onBackspaceEmpty();
            }
          }}
        />
      </View>
    </View>
  );
}

export interface PaletteResultsListProps {
  readonly entries: Accessor<readonly PaletteListEntry[]>;
  readonly listLabel: Accessor<string>;
  readonly activeId: Accessor<string>;
  readonly quickSwitchPhase: Accessor<QuickSwitchPhase>;
  readonly actionsOpen: Accessor<boolean>;
  readonly onSelectRow: (row: PaletteResultRowVm) => void;
}

/**
 * Virtualized Command palette results list (`nsh` `<List>`).
 * Keeps the list container mounted across query and highlight changes so `nsh test --trace`
 * observes zero container rebuilds.
 */
export function PaletteResultsList(props: PaletteResultsListProps) {
  const listHeight = () => {
    const items = props.entries();
    if (items.length === 0) return 72;
    let total = 0;
    for (const entry of items) {
      total += entry.kind === "group" ? 30 : 40;
    }
    const minH = props.actionsOpen() ? 332 : 0;
    return Math.min(420, Math.max(minH, total));
  };

  return (
    <View
      testID="command-palette-results"
      role="listbox"
      accessibilityLabel={props.listLabel()}
      class="px-2 pt-1.5 pb-2"
      style={{ height: listHeight() + 14 }}
    >
      <List
        testID="command-palette-list"
        each={props.entries()}
        keyExtractor={(entry) => entry.key}
        estimatedItemSize={40}
        class="flex-1 w-full"
        empty={
          <View class="h-[72px] py-6 px-3 items-center justify-center">
            <Text
              testID="command-palette-empty"
              role="status"
              class="text-(--text-body-lg) text-fg-muted"
            >
              No results found
            </Text>
          </View>
        }
      >
        {(entry) => {
          const item = entry();
          return item.kind === "group" ? (
            <View testID={`palette-group-${item.label}`} class="px-3 pt-2.5 pb-1 select-none">
              <Text class="text-(--text-label) font-semibold text-fg-subtle">{item.label}</Text>
            </View>
          ) : (
            <PaletteRow
              row={item.row}
              selected={item.row.id === props.activeId()}
              switchingKbd={
                props.quickSwitchPhase() === "switching" && item.row.id === props.activeId()
              }
              onSelect={props.onSelectRow}
            />
          );
        }}
      </List>
    </View>
  );
}

export interface PaletteFooterProps {
  readonly hintsLeft: Accessor<readonly string[]>;
  readonly hintsRight: Accessor<readonly string[]>;
}

/**
 * 38px Command palette footer hints bar (`DeskPalette.dc.html`).
 */
export function PaletteFooter(props: PaletteFooterProps) {
  return (
    <View
      testID="command-palette-footer"
      class="h-[38px] px-5 border-t border-line-hair flex-row items-center justify-between select-none"
    >
      <View class="flex-row items-center gap-4">
        <Each of={props.hintsLeft()} key={(hint) => hint}>
          {(hint) => <Text class="text-(--text-caption) text-fg-subtle">{hint()}</Text>}
        </Each>
      </View>
      <View class="flex-row items-center gap-4">
        <Each of={props.hintsRight()} key={(hint) => hint}>
          {(hint) => <Text class="text-(--text-caption) text-fg-subtle">{hint()}</Text>}
        </Each>
      </View>
    </View>
  );
}
