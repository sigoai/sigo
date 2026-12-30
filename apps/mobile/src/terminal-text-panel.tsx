// The text on a terminal's screen as text of the system, over the terminal: a part of it can be selected and copied, and
// its links open. A long press on the terminal and `Select text` in its menu show it.
import { useStore } from "@sigo/state/react";
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";

import { FONT_FAMILY } from "./platform/theme/fontFamily.ts";
import { useTerminalGround } from "./platform/theme/useTerminalPalette.ts";
import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import { terminalFontSizeStore } from "./storage/preferences-storage.ts";
import { TERMINAL_MARGIN } from "./terminal-viewport-scroll.tsx";
import { Button } from "./ui/index.ts";

export function TerminalTextPanel({ text, onClose }: { text: string; onClose: () => void }) {
  const colors = useThemeColors();
  const terminalGround = useTerminalGround();
  const fontSize = useStore(terminalFontSizeStore, (value) => value);
  const shown = text || "No text on screen.";
  // oxlint-disable-next-line sigo/shell-visual-literal -- the size that the person chose for the terminal, not the app's type
  const textStyle = { color: colors.fg, fontFamily: FONT_FAMILY.mono[400], fontSize };
  return (
    <View
      testID="terminal-text-panel"
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: terminalGround ? colors.surfaceTerminal : colors.surfaceCanvas },
      ]}
      accessibilityViewIsModal
    >
      {Platform.OS === "ios" ? (
        // A selectable `Text` of iOS copies all of it or nothing; a text field that cannot be edited has the handles.
        <TextInput
          testID="terminal-text"
          multiline
          editable={false}
          allowFontScaling={false}
          dataDetectorTypes="link"
          value={shown}
          style={[styles.text, styles.field, textStyle]}
        />
      ) : (
        <ScrollView contentContainerStyle={styles.text}>
          <Text testID="terminal-text" selectable allowFontScaling={false} style={textStyle}>
            {shown}
          </Text>
        </ScrollView>
      )}
      <View style={styles.foot}>
        <Button size="regular" variant="secondary" onPress={onClose}>
          Back to terminal
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  text: { paddingHorizontal: TERMINAL_MARGIN, paddingVertical: 0 },
  field: { flex: 1 },
  foot: { alignItems: "center", paddingVertical: 8 },
});
