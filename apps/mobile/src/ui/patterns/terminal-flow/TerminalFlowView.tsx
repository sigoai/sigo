import type { FlowGlyph, FlowRow, TerminalFlow } from "@sigo/terminal-vt/flow";
import { decodeColor, STYLE, underlineStyle } from "@sigo/terminal-vt/layout";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import {
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
} from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { openLink } from "../../../platform/open-link.ts";
import { FONT_FAMILY } from "../../../platform/theme/fontFamily.ts";
import { readingRow, restoreFlowAnchor, type FlowReadingPosition } from "./reading-position.ts";

export interface TerminalFlowViewHandle {
  readText(): string;
}

interface TerminalFlowViewProps {
  flow: TerminalFlow;
  cellWidth: number;
  cellHeight: number;
  fontPoints: number;
  visibleRows: number;
  getReadingPosition: () => FlowReadingPosition | undefined;
  saveReadingPosition: (position: FlowReadingPosition) => void;
  pixel: number;
  background: string;
  foreground: string;
  onReadText: (text: string) => void;
  onFocusInput?: () => void;
  ref: Ref<TerminalFlowViewHandle>;
}

function terminalColor(value: number, fallback: string): string {
  const color = decodeColor(value);
  return color.kind === "rgb" ? `#${color.rgb.toString(16).padStart(6, "0")}` : fallback;
}

function segments(row: FlowRow) {
  const result: { column: number; link?: string; glyphs: FlowGlyph[] }[] = [];
  let column = row.startColumn;
  for (const glyph of row.glyphs) {
    const link =
      glyph.link && /^(?:https?:\/\/|mailto:)/i.test(glyph.link) ? glyph.link : undefined;
    const last = result.at(-1);
    if (last && last.link === link) last.glyphs.push(glyph);
    else result.push({ column, glyphs: [glyph], ...(link && { link }) });
    column += glyph.columns;
  }
  return result;
}

function parseTerminalLink(link: string): URL | undefined {
  if (Array.from(link).some((char) => char < " " || char === "\x7f")) return undefined;
  try {
    return new URL(link);
  } catch {
    return undefined;
  }
}

function openTerminalLink(link: string) {
  const url = parseTerminalLink(link);
  if (!url) {
    Alert.alert("Could not open the link", "The address in the terminal is not valid.");
    return;
  }
  if (url.protocol === "mailto:") {
    Alert.alert("Open mail link?", url.href, [
      { text: "Cancel", style: "cancel" },
      { text: "Open Mail", onPress: () => void openLink(url.href) },
    ]);
    return;
  }
  void openLink(url.href);
}

const wave = [0, 1, 2, 1];

function underlineStrokes(variant: number, width: number, pixel: number) {
  if (variant === 1) return [{ left: 0, bottom: pixel, width }];
  if (variant === 2) {
    return [
      { left: 0, bottom: 0, width },
      { left: 0, bottom: 2 * pixel, width },
    ];
  }
  const pitch = variant === 3 ? pixel : variant === 4 ? 2 * pixel : 4 * pixel;
  const stroke = variant === 5 ? 3 * pixel : pixel;
  return Array.from({ length: Math.ceil(width / pitch) }, (_, index) => ({
    left: index * pitch,
    bottom: variant === 3 ? (wave[index % wave.length] ?? 0) * pixel : pixel,
    width: Math.min(stroke, width - index * pitch),
  }));
}

function useBlinkPhase(flow: TerminalFlow) {
  const reduceMotion = useReducedMotion();
  const blinking =
    !reduceMotion &&
    flow.rows.some((row) => row.glyphs.some(({ style }) => (style & STYLE.blink) !== 0));
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (!blinking) return;
    const timer = setInterval(() => setVisible((phase) => !phase), 500);
    return () => clearInterval(timer);
  }, [blinking]);
  return !blinking || visible;
}

export function TerminalFlowView({
  flow,
  cellWidth,
  cellHeight,
  fontPoints,
  visibleRows,
  getReadingPosition,
  saveReadingPosition,
  pixel,
  background,
  foreground,
  onReadText,
  onFocusInput,
  ref,
}: TerminalFlowViewProps) {
  const bottomRow = Math.max(0, flow.rows.length - visibleRows);
  const list = useRef<FlatList<FlowRow>>(null);
  const listHeight = useRef<number>(undefined);
  const firstVisible = useRef(bottomRow);
  const userScrolling = useRef(false);
  const blinkOn = useBlinkPhase(flow);

  function restoreScroll() {
    // Keep the last populated capture through synchronized output and temporary grid layouts.
    if (flow.rows.length === 0) return;
    const anchor = restoreFlowAnchor(getReadingPosition(), flow);
    saveReadingPosition({ flow, anchor });
    const height = listHeight.current ?? visibleRows * cellHeight;
    const bottom = Math.max(0, flow.rows.length * cellHeight - height);
    const target = anchor ? (readingRow(flow, anchor) + anchor.fraction) * cellHeight : bottom;
    const offset = Math.min(bottom, target);
    firstVisible.current = Math.floor(offset / cellHeight);
    list.current?.scrollToOffset({ offset, animated: false });
  }

  useLayoutEffect(restoreScroll, [
    flow,
    cellHeight,
    visibleRows,
    getReadingPosition,
    saveReadingPosition,
  ]);

  function recordUserScroll(event: NativeScrollEvent) {
    const { contentOffset, contentSize, layoutMeasurement } = event;
    const offset = Math.max(0, contentOffset.y);
    const row = offset / cellHeight;
    firstVisible.current = Math.floor(row);
    const visible = flow.rows[firstVisible.current];
    if (!visible) return;
    const distance = contentSize.height - layoutMeasurement.height - offset;
    saveReadingPosition({
      flow,
      anchor:
        distance <= pixel
          ? undefined
          : {
              line: visible.line,
              column: visible.startColumn,
              fraction: row - firstVisible.current,
            },
    });
  }

  function readText() {
    const firstRow = flow.rows[Math.min(firstVisible.current, flow.rows.length - 1)];
    const lastRow =
      flow.rows[Math.min(firstVisible.current + visibleRows - 1, flow.rows.length - 1)];
    if (!firstRow || !lastRow) return "";
    return flow.lines
      .slice(firstRow.line, lastRow.line + 1)
      .map((line) => line.text)
      .join("\n");
  }

  useImperativeHandle(ref, () => ({ readText }));

  return (
    <FlatList
      ref={list}
      testID="terminal-flow"
      style={[StyleSheet.absoluteFill, { backgroundColor: background }]}
      contentContainerStyle={styles.content}
      data={flow.rows}
      pinchGestureEnabled={false}
      getItemLayout={(_rows, index) => ({ index, length: cellHeight, offset: index * cellHeight })}
      initialScrollIndex={bottomRow}
      initialNumToRender={visibleRows}
      windowSize={5}
      keyExtractor={(row) => `${row.line}:${row.startColumn}`}
      onLayout={({ nativeEvent }) => {
        listHeight.current = nativeEvent.layout.height;
        if (!userScrolling.current) restoreScroll();
      }}
      onContentSizeChange={() => {
        if (!userScrolling.current) restoreScroll();
      }}
      onScrollBeginDrag={() => {
        userScrolling.current = true;
      }}
      onScrollEndDrag={({ nativeEvent }) => {
        if (userScrolling.current) recordUserScroll(nativeEvent);
        userScrolling.current = false;
      }}
      onMomentumScrollBegin={() => {
        userScrolling.current = true;
      }}
      onMomentumScrollEnd={({ nativeEvent }) => {
        if (userScrolling.current) recordUserScroll(nativeEvent);
        userScrolling.current = false;
      }}
      onScroll={({ nativeEvent }) => {
        if (userScrolling.current) recordUserScroll(nativeEvent);
      }}
      scrollEventThrottle={16}
      renderItem={({ item }) => (
        <Pressable
          accessible={false}
          onPress={onFocusInput}
          onLongPress={() => onReadText(readText())}
          style={[styles.row, { height: cellHeight }]}
          testID="terminal-flow-row"
        >
          {segments(item).map((segment) => {
            let column = segment.column;
            const glyphs = segment.glyphs.map((glyph) => {
              const key = column;
              column += glyph.columns;
              const fg = terminalColor(glyph.foreground, foreground);
              const bg = terminalColor(glyph.background, background);
              const inverse = (glyph.style & STYLE.inverse) !== 0;
              const variant = underlineStyle(glyph.style);
              const underline = variant || ((glyph.style & STYLE.underline) !== 0 ? 1 : 0);
              const strike = (glyph.style & STYLE.strikethrough) !== 0;
              const width = cellWidth * glyph.columns;
              const color = inverse ? bg : fg;
              const opacity =
                glyph.style & STYLE.invisible || (!blinkOn && glyph.style & STYLE.blink)
                  ? 0
                  : glyph.style & STYLE.faint
                    ? 0.65
                    : 1;
              const decorations = underline ? underlineStrokes(underline, width, pixel) : [];
              const line = { height: pixel, opacity, backgroundColor: color };
              return (
                <View key={key} style={{ width, backgroundColor: inverse ? fg : bg }}>
                  <Text
                    allowFontScaling={false}
                    numberOfLines={1}
                    ellipsizeMode="clip"
                    style={[
                      styles.glyph,
                      {
                        color,
                        fontSize: fontPoints,
                        lineHeight: cellHeight,
                        fontFamily:
                          glyph.style & STYLE.bold ? FONT_FAMILY.mono[700] : FONT_FAMILY.mono[400],
                        fontStyle: glyph.style & STYLE.italic ? "italic" : "normal",
                        opacity,
                        textDecorationLine: strike ? "line-through" : "none",
                      },
                    ]}
                  >
                    {glyph.text}
                  </Text>
                  {Boolean(glyph.style & STYLE.overline) && (
                    <View
                      testID="terminal-flow-decoration"
                      pointerEvents="none"
                      style={[styles.decoration, line, { top: 0, left: 0, width }]}
                    />
                  )}
                  {decorations.map((stroke) => (
                    <View
                      key={`${stroke.left}:${stroke.bottom}`}
                      testID="terminal-flow-decoration"
                      pointerEvents="none"
                      style={[styles.decoration, line, stroke]}
                    />
                  ))}
                </View>
              );
            });
            const link = segment.link;
            const label = segment.glyphs
              .map((glyph) => (glyph.style & STYLE.invisible ? " " : glyph.text))
              .join("");
            return link ? (
              <Pressable
                key={segment.column}
                accessibilityRole="link"
                accessibilityLabel={label}
                onPress={() => openTerminalLink(link)}
                onLongPress={() => onReadText(readText())}
                style={styles.row}
              >
                {glyphs}
              </Pressable>
            ) : (
              <View key={segment.column} accessible accessibilityLabel={label} style={styles.row}>
                {glyphs}
              </View>
            );
          })}
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: "flex-end" },
  row: { flexDirection: "row" },
  glyph: { includeFontPadding: false },
  decoration: { position: "absolute" },
});
