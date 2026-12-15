import { useEffect } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";

import { terminalToolInfo, terminalToolOptions, type TerminalToolKey } from "./terminal-tools.ts";
import { ChoiceSheet, GlassIconButton, Sheet, Tag, useCopy, useSheet } from "./ui/index.ts";

// Terminal "More" menu: screen text, terminal history, and clipboard actions.

export interface TerminalToolsMenuProps {
  readonly address: string;
  readonly coreId: string;
  readonly href: string;
  readonly terminalId: string | undefined;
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
  terminalId,
  folder,
  computer,
  canRead,
  canToggleHistory,
  historyOn,
  onReadScreen,
  onToggleHistory,
  testID = "terminal-more",
}: TerminalToolsMenuProps) {
  const sheet = useSheet<() => void>();
  const { copy, isCopied, error } = useCopy();
  const copyTarget = (value: string | null) =>
    value === href ? "link" : value === terminalId ? "ID" : undefined;
  const failedTarget = copyTarget(error);
  const copiedTarget = copyTarget(
    isCopied(href) ? href : terminalId && isCopied(terminalId) ? terminalId : null,
  );
  const copyError = failedTarget && `Could not copy terminal ${failedTarget}`;
  const announcement = copyError ?? (copiedTarget && `Terminal ${copiedTarget} copied`);
  const options = terminalToolOptions({ canRead, canToggleHistory, historyOn, terminalId });
  const info = terminalToolInfo({ address, coreId, folder, computer });
  const footer = copyError ? `${info}\n${copyError}. Please try again.` : info;

  useEffect(() => {
    if (announcement) AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement]);

  function select(key: TerminalToolKey) {
    if (key === "read") sheet.confirm(onReadScreen);
    else if (key === "history") sheet.confirm(onToggleHistory);
    else if (key === "copy") sheet.confirm(() => copy(href));
    else if (terminalId !== undefined) sheet.confirm(() => copy(terminalId));
  }

  async function present() {
    const outcome = await sheet.present();
    if (outcome.status === "confirmed") outcome.value();
  }

  return {
    testID,
    open: () => void present(),
    feedback: copyError ? (
      <Tag tone="destructive">{copyError}</Tag>
    ) : announcement ? (
      <Tag tone="success">{announcement}</Tag>
    ) : null,
    sheet: (
      <Sheet controller={sheet} testID={`${testID}-sheet`}>
        <ChoiceSheet<TerminalToolKey>
          title="Terminal"
          options={options}
          onSelect={select}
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
