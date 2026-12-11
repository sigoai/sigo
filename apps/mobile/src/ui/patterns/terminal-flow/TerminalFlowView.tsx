import type { FlowGlyph, FlowRow, TerminalFlow } from "@sigo/terminal-vt/flow";
import { decodeColor, STYLE } from "@sigo/terminal-vt/layout";
import { useImperativeHandle, useRef, type Ref } from "react";
import { FlatList, Linking, Pressable, StyleSheet, Text, View } from "react-native";

import { FONT_FAMILY } from "../../../platform/theme/fontFamily.ts";

export interface TerminalFlowViewHandle {
  readText(): string;
}

interface TerminalFlowViewProps {
  flow: TerminalFlow;
  cellWidth: number;
  cellHeight: number;
  fontPoints: number;
  visibleRows: number;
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
    const link = glyph.link && /^https?:\/\//i.test(glyph.link) ? glyph.link : undefined;
    const last = result.at(-1);
    if (last && last.link === link) last.glyphs.push(glyph);
    else result.push({ column, glyphs: [glyph], ...(link && { link }) });
    column += glyph.columns;
  }
  return result;
}

function openLink(link: string) {
  // Terminals can include arbitrary hyperlinks. Only web destinations go to the system browser.
  void Linking.openURL(link).catch(() => undefined);
}

export function TerminalFlowView({
  flow,
  cellWidth,
  cellHeight,
  fontPoints,
  visibleRows,
  background,
  foreground,
  onReadText,
  onFocusInput,
  ref,
}: TerminalFlowViewProps) {
  const bottomRow = Math.max(0, flow.rows.length - visibleRows);
  const list = useRef<FlatList<FlowRow>>(null);
  const firstVisible = useRef(bottomRow);
  const following = useRef(true);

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
      getItemLayout={(_rows, index) => ({ index, length: cellHeight, offset: index * cellHeight })}
      initialScrollIndex={bottomRow}
      initialNumToRender={visibleRows}
      keyExtractor={(row) => `${row.line}:${row.startColumn}`}
      onContentSizeChange={() => {
        if (!following.current) return;
        firstVisible.current = bottomRow;
        list.current?.scrollToEnd({ animated: false });
      }}
      onScroll={({ nativeEvent }) => {
        firstVisible.current = Math.max(0, Math.floor(nativeEvent.contentOffset.y / cellHeight));
        following.current =
          nativeEvent.contentSize.height -
            nativeEvent.layoutMeasurement.height -
            nativeEvent.contentOffset.y <
          cellHeight;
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
              const underline = (glyph.style & STYLE.underline) !== 0;
              const strike = (glyph.style & STYLE.strikethrough) !== 0;
              return (
                <View
                  key={key}
                  style={{ width: cellWidth * glyph.columns, backgroundColor: inverse ? fg : bg }}
                >
                  <Text
                    allowFontScaling={false}
                    numberOfLines={1}
                    ellipsizeMode="clip"
                    style={[
                      styles.glyph,
                      {
                        color: inverse ? bg : fg,
                        fontSize: fontPoints,
                        lineHeight: cellHeight,
                        fontFamily:
                          glyph.style & STYLE.bold ? FONT_FAMILY.mono[700] : FONT_FAMILY.mono[400],
                        fontStyle: glyph.style & STYLE.italic ? "italic" : "normal",
                        opacity:
                          glyph.style & STYLE.invisible ? 0 : glyph.style & STYLE.faint ? 0.65 : 1,
                        textDecorationLine:
                          underline && strike
                            ? "underline line-through"
                            : underline
                              ? "underline"
                              : strike
                                ? "line-through"
                                : "none",
                      },
                    ]}
                  >
                    {glyph.text}
                  </Text>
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
                onPress={() => openLink(link)}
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
});
