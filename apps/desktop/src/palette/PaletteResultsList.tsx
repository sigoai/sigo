import { type Accessor, computed, effect, type InputRef, signal, Text, View } from "nsh";
import { Input } from "nsh/base";

import { Icon, List, type SpaceIcon } from "../ui/index.ts";
import { useListSearchKeys } from "./list-search-keys.ts";
import type { QuickSwitchPhase } from "./palette-model.ts";
import type { PaletteRange } from "./palette-range.ts";
import type { PaletteListEntry, PaletteResultRowVm, PaletteScopeChipVm } from "./palette-types.ts";
import { PaletteRangeButton } from "./PaletteRangeButton.tsx";
import { PaletteRow } from "./PaletteRow.tsx";

export interface PaletteHeaderProps {
  readonly chips: Accessor<readonly PaletteScopeChipVm[]>;
  readonly query: Accessor<string>;
  readonly placeholder: Accessor<string>;
  /** `false` while Actions is open, which has its own field. The keyboard comes back after it. */
  readonly hasKeyboard: Accessor<boolean>;
  /** Which computers are searched; `null` when there is nothing to choose. */
  readonly range: Accessor<PaletteRange | null>;
  readonly onEverywhere: (everywhere: boolean) => void;
  readonly onPopScope: () => void;
  readonly onQueryChange: (value: string) => void;
  readonly onMoveSelection: (delta: number) => void;
  readonly onSubmit: () => void;
  readonly onEscape: () => void;
  readonly onBackspaceEmpty: () => void;
}

/**
 * Search field of the Command palette, with the Scopes before it and the computers after it
 * (`DeskPalette.dc.html`).
 */
export function PaletteHeader(props: PaletteHeaderProps) {
  const searchFocused = signal(false);
  const input = signal<InputRef | undefined>(undefined);
  effect(() => {
    if (props.hasKeyboard()) input()?.focus();
  });

  useListSearchKeys(searchFocused, {
    onMove: (delta) => props.onMoveSelection(delta),
    onEscape: () => props.onEscape(),
  });

  return (
    <View
      testID="command-palette-header"
      class="h-[56px] shrink-0 flex-row items-center gap-3 pl-5 pr-4 select-none"
    >
      <View class="w-5 h-5 shrink-0 items-center justify-center">
        <Icon name="search" size="lg" tone="muted" />
      </View>

      <Each of={props.chips()} key={(chip) => chip.key}>
        {(chip) => (
          <View
            testID={`palette-chip-${chip().label}`}
            role="button"
            accessibilityLabel={chip().aria}
            class="h-[26px] shrink-0 flex-row pl-2.5 pr-2 gap-1 rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-strong items-center justify-center cursor-default"
            onPress={props.onPopScope}
          >
            <Text class="text-(--text-body) font-medium text-fg">{chip().label}</Text>
            <Icon name="x" size="xs" tone="muted" />
          </View>
        )}
      </Each>

      <View class="flex-1 min-w-0">
        <Input
          ref={(field: InputRef) => input.set(field)}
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

      <PaletteRangeButton range={props.range} onEverywhere={props.onEverywhere} />
    </View>
  );
}

export interface PaletteResultsListProps {
  readonly entries: Accessor<readonly PaletteListEntry[]>;
  readonly listLabel: Accessor<string>;
  readonly activeId: Accessor<string>;
  readonly quickSwitchPhase: Accessor<QuickSwitchPhase>;
  readonly spaceIcon: (row: PaletteResultRowVm) => SpaceIcon | null | undefined;
  readonly onSelectRow: (row: PaletteResultRowVm) => void;
}

/**
 * Virtualized Command palette results list (`nsh` `<List>`).
 * Keeps the list container mounted across query and highlight changes so `nsh test --trace`
 * observes zero container rebuilds.
 */
export function PaletteResultsList(props: PaletteResultsListProps) {
  return (
    <View
      testID="command-palette-results"
      role="listbox"
      accessibilityLabel={props.listLabel()}
      class="flex-1 min-h-0"
      // The rows go out before the buttons at the foot, which lie over them.
      style={{ maskImage: "linear-gradient(to top, transparent 14px, black 60px)" }}
    >
      <List
        testID="command-palette-list"
        each={props.entries()}
        keyExtractor={(entry) => entry.key}
        estimatedItemSize={40}
        contentStyle={{ paddingHorizontal: 8, paddingBottom: 56 }}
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
          // The list gives a cell other entries, so each is read where it is shown.
          const group = computed(() => {
            const item = entry();
            return item.kind === "group" ? item.label : null;
          });
          const row = computed(() => {
            const item = entry();
            return item.kind === "row" ? item.row : null;
          });
          const active = computed(() => row()?.id === props.activeId());
          return (
            <>
              <If when={group()}>
                {(label) => (
                  <View testID={`palette-group-${label()}`} class="px-3 pt-2 pb-1.5 select-none">
                    <Text class="text-(--text-label) font-medium text-fg-subtle">{label()}</Text>
                  </View>
                )}
              </If>
              <If when={row()}>
                {(shown) => (
                  <PaletteRow
                    row={shown()}
                    selected={active()}
                    switchingKbd={props.quickSwitchPhase() === "switching" && active()}
                    spaceIcon={props.spaceIcon}
                    onSelect={props.onSelectRow}
                  />
                )}
              </If>
            </>
          );
        }}
      </List>
    </View>
  );
}
