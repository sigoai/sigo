import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";

import { Icon, type IconName } from "../ui/index.ts";
import { useListSearchKeys } from "./list-search-keys.ts";
import type { PaletteActionId, PaletteActionRowVm } from "./palette-types.ts";

/** The icon of each action, as in the menus, and its part of the list: a line is between two parts. */
const LOOK: Readonly<Record<PaletteActionId, readonly [icon: IconName, part: number]>> = {
  "item.open": ["corner-down-left", 0],
  "command.run": ["corner-down-left", 0],
  "space.open": ["corner-down-left", 0],
  "space.new-tab": ["terminal", 0],
  "terminal.open": ["corner-down-left", 0],
  "terminal.open-right": ["columns-2", 0],
  "space.open-in-finder": ["folder-open", 1],
  "space.rename": ["pencil", 1],
  "space.copy-path": ["copy", 1],
  "terminal.rename": ["pencil", 1],
  "terminal.copy-id": ["copy", 1],
  "space.new-worktree": ["plus", 2],
  "space.open-worktree": ["git-branch", 2],
  "terminal.close": ["x", 3],
  "item.favorite": ["star", 4],
};

export interface PaletteActionsOverlayProps {
  readonly itemTitle: string;
  readonly actions: readonly PaletteActionRowVm[];
  readonly selectedIndex: number;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly onSelectIndex: (index: number) => void;
  readonly onRunAction: (action: PaletteActionRowVm) => void;
  readonly onEscape: () => void;
}

/**
 * Bottom-right anchored 300px independent Actions popover inside `DeskPalette`
 * (`DeskPalette.dc.html` `actions` view, `⌘K`).
 */
export function PaletteActionsOverlay(props: PaletteActionsOverlayProps) {
  const searchFocused = signal(false);
  useListSearchKeys(searchFocused, {
    onMove: (delta) => {
      const count = props.actions.length;
      if (count > 0) props.onSelectIndex((props.selectedIndex + delta + count) % count);
    },
    onEscape: () => props.onEscape(),
  });

  return (
    <View
      testID="command-palette-actions"
      role="menu"
      accessibilityLabel={`Actions for ${props.itemTitle}`}
      class="absolute right-3 bottom-[50px] z-20 w-[300px] rounded-(--radius-card) corner-squircle bg-surface-popover border border-line-hair overflow-hidden select-none"
    >
      <View class="px-3.5 pt-2.5 pb-1.5">
        <Text class="text-(--text-label) font-semibold text-fg-subtle truncate">
          {props.itemTitle}
        </Text>
      </View>

      <View class="px-1 pb-1 flex-col">
        <Each of={props.actions} key={(action) => action.id}>
          {(action, index) => {
            const startsPart = () => {
              const above = props.actions[index() - 1];
              return above !== undefined && LOOK[above.id][1] !== LOOK[action().id][1];
            };
            return (
              <View class="flex-col">
                <If when={startsPart()}>
                  <View class="h-px -mx-1 my-1 bg-line-hair" />
                </If>
                <View
                  testID={`palette-action-${action().id}`}
                  role="menuitem"
                  accessibilityLabel={action().title}
                  class={`h-7 flex-row items-center gap-2 px-2 rounded-(--radius-inner) corner-squircle cursor-default ${
                    index() === props.selectedIndex ? "bg-fill-strong" : "hover:bg-fill-hover"
                  }`}
                  onPress={() => props.onRunAction(action())}
                >
                  <Icon name={LOOK[action().id][0]} size="sm" tone="muted" />
                  <Text class="flex-1 text-(--text-body) text-fg truncate">{action().title}</Text>
                  {action().kbd ? (
                    <Text class="shrink-0 text-(--text-label) text-fg-subtle">{action().kbd}</Text>
                  ) : null}
                </View>
              </View>
            );
          }}
        </Each>
      </View>

      <View class="h-[40px] px-3.5 border-t border-line-hair flex-row items-center">
        <View class="flex-1">
          <Input
            testID="palette-actions-search"
            value={props.query}
            placeholder="Search actions"
            accessibilityLabel="Search actions"
            autoFocus
            class="text-(--text-body) text-fg placeholder:text-fg-subtle"
            onChange={({ value }) => {
              props.onQueryChange(value);
              props.onSelectIndex(0);
            }}
            onSubmit={() => {
              const target = props.actions[props.selectedIndex] ?? props.actions[0];
              if (target) props.onRunAction(target);
            }}
            onFocus={() => searchFocused.set(true)}
            onBlur={() => searchFocused.set(false)}
          />
        </View>
      </View>
    </View>
  );
}
