import { useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";

interface TerminalViewportScrollProps {
  grid: { cols: number; cellWidth: number } | undefined;
  onLayout: (event: LayoutChangeEvent) => void;
  children: ReactNode;
}

const trackWidth = 50;

/** Beside the text, inside what scrolls (board IOSTerminal): a drag may start there as well. */
export const TERMINAL_MARGIN = 16;

function clampOffset(offset: number, overflow: number) {
  return Math.max(0, Math.min(offset, overflow));
}

export function TerminalViewportScroll({ grid, onLayout, children }: TerminalViewportScrollProps) {
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [contentWidth, setContentWidth] = useState(0);
  const [offset, setOffset] = useState(0);

  const overflow = contentWidth - frame.width;
  const position = clampOffset(offset, overflow);
  // Blank margin reserved by the native canvas for physical-pixel rounding does not count as column overflow.
  const visible =
    grid &&
    Number.isFinite(position) &&
    frame.width > 0 &&
    frame.height >= 36 &&
    overflow > 0 &&
    grid.cols * grid.cellWidth > frame.width - 2 * TERMINAL_MARGIN;
  const edge = position <= 1 ? "left" : overflow - position <= 1 ? "right" : "middle";
  const thumbWidth = visible ? Math.max(2, (frame.width / contentWidth) * trackWidth) : 0;

  return (
    <>
      <ScrollView
        style={styles.scroll}
        horizontal
        // Text that fits stays where it is, also under a drag that is not quite straight.
        scrollEnabled={overflow > 1}
        nestedScrollEnabled
        pinchGestureEnabled={false}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          // Native offset gets clamped when the layout widens, and some layout updates do not emit a scroll event.
          if (contentWidth > 0) setOffset((current) => clampOffset(current, contentWidth - width));
          setFrame({ width, height });
          onLayout(event);
        }}
        onContentSizeChange={(width) => {
          if (frame.width > 0) setOffset((current) => clampOffset(current, width - frame.width));
          setContentWidth(width);
        }}
        onScroll={({ nativeEvent }) => setOffset(nativeEvent.contentOffset.x)}
        scrollEventThrottle={16}
      >
        {children}
      </ScrollView>
      {visible && (
        <View
          accessible
          accessibilityLabel={`Viewport position: ${edge}, ${grid.cols} columns total`}
          pointerEvents="none"
          testID="terminal-viewport-position"
          className="absolute right-4 top-2 flex-row items-center gap-2 rounded-md border border-line bg-surface-float px-2 py-1"
        >
          <View style={styles.track} className="rounded-sm bg-fill-key">
            <View
              className="h-full rounded-sm bg-accent"
              style={{ width: thumbWidth, left: (position / overflow) * (trackWidth - thumbWidth) }}
            />
          </View>
          <Text className="text-caption text-fg-muted">{`${grid.cols} cols`}</Text>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  track: { width: trackWidth, height: 10 },
});
