import { type Accessor, Text, View } from "nsh";
import type { PaneSummarySnapshot } from "sigo-native";

export interface TerminalHistoryBoundaryProps {
  readonly pane: Accessor<PaneSummarySnapshot | undefined>;
  /** Another status capsule already sits at the top of the viewport, so this one goes below it. */
  readonly belowStatus?: Accessor<boolean>;
}

const BOUNDARY_COPY: ReadonlyMap<string, string> = new Map([
  ["earliest", "Earliest available output"],
  ["trimmed", "Earlier output exceeded retention limit"],
]);

/**
 * Says whether the top of local history is where the output starts or where older lines were
 * dropped (`TerminalViewport.dc.html`, `state=earliest|trimmed`). An overlay without pointer events,
 * so it never changes the terminal size.
 */
export function TerminalHistoryBoundary(props: TerminalHistoryBoundaryProps) {
  return (
    <>
      {() => {
        const current = props.pane();
        const copy = current && BOUNDARY_COPY.get(current.viewport.historyBoundary);
        if (!current || !copy) return null;
        const offset = current.search.searchOpen
          ? "top-14"
          : props.belowStatus?.()
            ? "top-9"
            : "top-2";
        return (
          <View
            testID={`terminal-history-boundary-${current.paneId}`}
            role="status"
            accessibilityLabel={copy}
            class={`absolute inset-x-0 ${offset} z-10 items-center pointer-events-none`}
          >
            <Text class="px-2.5 py-1 bg-surface-popover border border-line-hair rounded-(--radius-capsule) text-(--text-caption) text-fg-on-popover select-none">
              {copy}
            </Text>
          </View>
        );
      }}
    </>
  );
}
