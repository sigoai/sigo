import { useEffect } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";

import { terminalToolInfo, terminalToolOptions, type TerminalToolKey } from "./terminal-tools.ts";
import { ChoiceSheet, GlassIconButton, Sheet, Tag, useCopy, useSheet } from "./ui/index.ts";

// Terminal "More" menu: consolidates reading screen text, panning/scrolling history, and copying the
// link into a discoverable entry point. Terminal address, core, and working directory remain as
// info rows instead of cluttering the terminal body; accessibility actions move here rather than being removed.

export interface TerminalToolsMenuProps {
  readonly address: string;
  readonly coreId: string;
  readonly href: string;
  readonly folder: string | undefined;
  readonly computer: string | undefined;
  readonly canRead: boolean;
  readonly canToggleHistory: boolean;
  readonly historyOn: boolean;
  readonly onReadScreen: () => void;
  readonly onToggleHistory: () => void;
  readonly testID?: string | undefined;
}

/**
 * More menu state: the Terminal tools sheet and the copy feedback. The phone opens it from the native bar's `More`
 * item (`open`); iPad and the compact landscape row use the in-content `TerminalToolsMenu` trigger. Render `sheet`
 * once in the screen content.
 */
export function useTerminalTools({
  address,
  coreId,
  href,
  folder,
  computer,
  canRead,
  canToggleHistory,
  historyOn,
  onReadScreen,
  onToggleHistory,
  testID = "terminal-more",
}: TerminalToolsMenuProps) {
  const sheet = useSheet<TerminalToolKey>();
  const { copy, isCopied, error } = useCopy();
  const copied = isCopied(href);
  const copyFailed = error === href;
  const options = terminalToolOptions({
    canRead,
    canToggleHistory,
    historyOn,
  });
  const info = terminalToolInfo({ address, coreId, folder, computer });
  const footer = copyFailed ? `${info}\nCould not copy terminal link. Please try again.` : info;

  useEffect(() => {
    if (copyFailed) AccessibilityInfo.announceForAccessibility("Could not copy terminal link");
    else if (copied) AccessibilityInfo.announceForAccessibility("Terminal link copied");
  }, [copied, copyFailed]);

  function run(key: TerminalToolKey) {
    if (key === "read") onReadScreen();
    else if (key === "history") onToggleHistory();
    else copy(href);
  }

  async function present() {
    const outcome = await sheet.present();
    if (outcome.status === "confirmed") run(outcome.value);
  }

  return {
    testID,
    open: () => void present(),
    feedback: copyFailed ? (
      <Tag tone="destructive">Copy failed</Tag>
    ) : copied ? (
      <Tag tone="success">Copied</Tag>
    ) : null,
    sheet: (
      <Sheet controller={sheet} testID={`${testID}-sheet`}>
        <ChoiceSheet<TerminalToolKey>
          title="Terminal"
          options={options}
          onSelect={sheet.confirm}
          testID={testID}
          footer={footer}
        />
      </Sheet>
    ),
  };
}

export type TerminalTools = ReturnType<typeof useTerminalTools>;

/** In-content More trigger (iPad header, compact landscape row): copy feedback + glass `More` button. */
export function TerminalToolsMenu({ tools }: { readonly tools: TerminalTools }) {
  return (
    <View style={styles.tools}>
      {tools.feedback}
      <GlassIconButton
        name="ellipsis-horizontal"
        accessibilityLabel="More"
        onPress={tools.open}
        testID={`${tools.testID}-button`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  tools: { flexDirection: "row", alignItems: "center", gap: 8 },
});
