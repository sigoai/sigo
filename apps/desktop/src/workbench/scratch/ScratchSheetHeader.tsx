import { type Accessor, Text, View } from "nsh";
import type { ScratchSnapshot } from "sigo-native";

import { Icon, IconButton, Tooltip } from "../../ui/index.ts";

export interface ScratchSheetHeaderProps {
  readonly current: Accessor<ScratchSnapshot>;
  readonly rootName: Accessor<string>;
  readonly zoomLabel: Accessor<string>;
  readonly canOpenAsPane: Accessor<boolean>;
  readonly busyAsPane: Accessor<boolean>;
  readonly openAsPaneClass: Accessor<string>;
  readonly onSetFocus: (target: string) => void;
  readonly onOpenAsPane: () => void;
  readonly onToggleZoom: () => void;
  readonly onClose: () => void;
}

/** Single 40px ScratchTerminal board header (no generic Pane chrome). */
export function ScratchSheetHeader(props: ScratchSheetHeaderProps) {
  return (
    <View
      testID="scratch-sheet-header"
      class="h-[40px] shrink-0 flex-row items-center gap-2 pl-3.5 pr-2 border-b border-line-hair"
    >
      <Icon name="terminal" size="sm" tone="muted" class="w-[15px] h-[15px]" />
      <View class="flex-1 min-w-0 flex-row items-center">
        <Text
          testID="scratch-sheet-heading"
          role="header"
          accessibilityLevel={2}
          class="shrink-0 text-(--text-body) font-semibold text-fg select-none"
        >
          Scratch
        </Text>
        <Text
          testID="scratch-sheet-root"
          class="min-w-0 truncate text-(--text-body) text-fg-muted select-none"
        >
          {() => (props.rootName().length > 0 ? ` · ${props.rootName()}` : "")}
        </Text>
      </View>

      <View
        testID="scratch-sheet-open-as-pane"
        role="button"
        focusable
        accessibilityLabel="Open as pane"
        accessibilityState={{ disabled: !props.canOpenAsPane(), busy: props.busyAsPane() }}
        tooltip={<Tooltip>Open as pane ⌘↵</Tooltip>}
        class={props.openAsPaneClass()}
        onFocus={() => props.onSetFocus("scratch-header")}
        onPress={props.onOpenAsPane}
      >
        <Text class="text-[12.5px] leading-[18px] font-medium text-fg select-none">
          Open as pane
        </Text>
        <Text class="text-(--text-caption) font-sans font-normal text-fg-subtle select-none">
          ⌘↵
        </Text>
      </View>

      <IconButton
        testID="scratch-sheet-zoom"
        icon={props.current().zoomed ? "chevrons-down" : "chevrons-up"}
        size="md"
        variant="ghost"
        pressed={props.current().zoomed}
        accessibilityLabel={props.zoomLabel()}
        tooltip={<Tooltip>{() => `${props.zoomLabel()} ⌘⇧↵`}</Tooltip>}
        class="rounded-(--radius-inner)"
        onFocus={() => props.onSetFocus("scratch-header")}
        onPress={props.onToggleZoom}
      />

      <IconButton
        testID="scratch-sheet-close"
        icon="x-thin"
        size="md"
        variant="ghost"
        accessibilityLabel="Hide Scratch"
        tooltip={<Tooltip>Hide ⌘J</Tooltip>}
        class="rounded-(--radius-inner)"
        onFocus={() => props.onSetFocus("scratch-header")}
        onPress={props.onClose}
      />
    </View>
  );
}
