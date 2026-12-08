import { useEffect } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";

import { terminalToolInfo, terminalToolOptions, type TerminalToolKey } from "./terminal-tools.ts";
import { ChoiceSheet, GlassIconButton, Sheet, Tag, useCopy, useSheet } from "./ui/index.ts";

// Terminal "More" menu: consolidates reading screen text, panning/scrolling history, copying the
// link, and returning to Spaces into a discoverable entry point. Terminal address, core, and
// working directory remain as info rows instead of cluttering the terminal body; accessibility actions move here rather than being removed.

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
  /** Phone header action to return to the Spaces tab on Home; omitted on iPad where the sidebar stays visible. */
  readonly onSpaces?: (() => void) | undefined;
  readonly testID?: string | undefined;
}

export function TerminalToolsMenu({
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
  onSpaces,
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
    canGoSpaces: onSpaces !== undefined,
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
    else if (key === "copy") copy(href);
    else onSpaces?.();
  }

  async function open() {
    const outcome = await sheet.present();
    if (outcome.status === "confirmed") run(outcome.value);
  }

  return (
    <>
      <View style={styles.tools}>
        {copyFailed ? (
          <Tag tone="destructive">Copy failed</Tag>
        ) : (
          copied && <Tag tone="success">Copied</Tag>
        )}
        <GlassIconButton
          name="ellipsis-horizontal"
          accessibilityLabel="More"
          onPress={() => void open()}
          testID={`${testID}-button`}
        />
      </View>
      <Sheet controller={sheet} testID={`${testID}-sheet`}>
        <ChoiceSheet<TerminalToolKey>
          title="Terminal"
          options={options}
          onSelect={sheet.confirm}
          testID={testID}
          footer={footer}
        />
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({
  tools: { flexDirection: "row", alignItems: "center", gap: 8 },
});
