import { type Accessor, computed, Text, View } from "nsh";
import type { PaneSummarySnapshot, PeekSnapshotVm } from "sigo-native";

import {
  type PaneSurfaceHandle,
  TerminalSearchBar,
  TerminalSurface,
} from "../../terminal/index.ts";

const SKELETON_WIDTHS = [
  "w-[260px]",
  "w-[340px]",
  "w-[420px]",
  "w-[300px]",
  "w-[220px]",
  "w-[380px]",
] as const;

export interface TerminalPeekBodyProps {
  readonly peek: Accessor<PeekSnapshotVm>;
  readonly pane: Accessor<PaneSummarySnapshot | undefined>;
  readonly pinPreview: Accessor<boolean>;
  readonly onSurface: (surface: PaneSurfaceHandle) => void;
  readonly onFocusTerminal: () => void;
  readonly onSearchFocusChange: (focused: boolean) => void;
  readonly onToggleFit: () => void;
}

/** The peeked screen: skeleton until the first frame, then the terminal with its search bar. */
export function TerminalPeekBody(props: TerminalPeekBodyProps) {
  // Every peeked terminal uses the same pane ID, so its terminal ID decides when to mount anew.
  const screen = computed(() =>
    props.peek().terminal.kind === "loading" ? null : props.peek().terminalId,
  );
  const canFit = computed(
    () =>
      screen() !== null &&
      props.peek().terminal.kind !== "exited" &&
      props.peek().controlMode !== "Controlled",
  );
  const fitLabel = computed(() => (props.peek().fitMode === "fitted" ? "Actual size" : "Fit view"));

  return (
    <View class="relative flex-1 bg-surface-card overflow-hidden">
      {screen() === null ? (
        <View
          testID="terminal-peek-loading"
          role="status"
          accessibilityLabel="Connecting to the terminal"
          class="flex-col gap-3 px-4 pt-[18px]"
        >
          {SKELETON_WIDTHS.map((widthClass) => (
            <View class={`h-[8px] ${widthClass} rounded-(--radius-capsule) bg-fill-regular`} />
          ))}
          <Text class="text-(--text-label) text-fg-muted select-none">
            Connecting to the terminal
          </Text>
        </View>
      ) : (
        <>
          {/* The Peek holds the keyboard while Observing too: focus never takes control. */}
          <TerminalSurface
            paneId={props.peek().paneId}
            mountKey={props.pane()?.mountKey}
            visible
            focused
            minHeight={240}
            onSurface={props.onSurface}
          />
          <TerminalSearchBar
            pane={props.pane}
            onFocusTerminal={props.onFocusTerminal}
            onFocusChange={props.onSearchFocusChange}
          />
          {canFit() ? (
            <View
              testID="terminal-peek-fit-toggle"
              role="button"
              focusable
              accessibilityLabel={fitLabel()}
              class="absolute right-4 bottom-2 h-[28px] px-2.5 items-center justify-center rounded-(--radius-capsule) bg-surface-popover border border-line-hair hover:bg-fill-hover cursor-default select-none"
              onPress={props.onToggleFit}
            >
              <Text class="text-(--text-label) text-fg">{fitLabel()}</Text>
            </View>
          ) : null}
        </>
      )}

      {props.pinPreview() ? (
        <View
          testID="terminal-peek-drop-preview"
          class="absolute inset-y-2 right-2 w-1/2 rounded-(--radius-card) border-2 border-accent bg-accent-dim"
          style={{ pointerEvents: "none" }}
        />
      ) : null}
    </View>
  );
}
