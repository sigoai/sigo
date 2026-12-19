import { Text, View } from "nsh";
import { Input } from "nsh/base";

import type { PaletteActionRowVm } from "./palette-types.ts";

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

      <View class="px-1.5 pb-1.5 flex-col">
        <Each of={props.actions} key={(action) => action.id}>
          {(action, index) => (
            <View
              testID={`palette-action-${action().id}`}
              role="menuitem"
              accessibilityLabel={action().title}
              class={`h-[34px] flex-row items-center justify-between gap-2.5 px-2 rounded-(--radius-row) corner-squircle cursor-default ${
                index() === props.selectedIndex ? "bg-fill-selected" : "hover:bg-fill-hover"
              }`}
              onPress={() => props.onRunAction(action())}
            >
              <Text
                class={`flex-1 text-(--text-body) truncate ${action().destructive ? "text-danger" : "text-fg"}`}
              >
                {action().title}
              </Text>
              {action().kbd ? (
                <View class="h-[20px] shrink-0 px-2 rounded-(--radius-capsule) bg-fill-regular items-center justify-center">
                  <Text class="text-(--text-caption) text-fg-muted">{action().kbd}</Text>
                </View>
              ) : null}
            </View>
          )}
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
            onKeyPress={({ key }) => {
              if (key === "Escape") {
                props.onEscape();
              } else if (key === "ArrowDown" && props.actions.length > 0) {
                props.onSelectIndex((props.selectedIndex + 1) % props.actions.length);
              } else if (key === "ArrowUp" && props.actions.length > 0) {
                props.onSelectIndex(
                  (props.selectedIndex - 1 + props.actions.length) % props.actions.length,
                );
              }
            }}
          />
        </View>
      </View>
    </View>
  );
}
