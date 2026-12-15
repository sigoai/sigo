import { useEffect } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";

import type { PageHeaderItem } from "./page-header/page-header.ts";
import {
  terminalToolInfo,
  terminalToolOptions,
  type TerminalToolKey,
  type TerminalView,
} from "./terminal-tools.ts";
import {
  ChoiceSheet,
  GlassIconButton,
  Segmented,
  Sheet,
  Tag,
  useCopy,
  useSheet,
} from "./ui/index.ts";

const VIEW_OPTIONS = [
  { value: "terminal", label: "Terminal", icon: "terminal-outline" },
  { value: "chat", label: "Chat", icon: "chatbubble-outline" },
] as const;

export interface TerminalViewSwitch {
  readonly current: TerminalView;
  readonly onSelect: (view: TerminalView) => void;
}

interface TerminalToolsMenuProps {
  readonly address: string;
  readonly coreId: string;
  readonly href: string;
  readonly folder: string | undefined;
  readonly computer: string | undefined;
  readonly viewSwitch?: TerminalViewSwitch | undefined;
  readonly onReadScreen?: (() => void) | undefined;
  readonly history?: { readonly on: boolean; readonly toggle: () => void } | undefined;
}

/** Native iOS header menu with a sheet fallback for Android and the compact landscape trigger. */
export function useTerminalTools({
  address,
  coreId,
  href,
  folder,
  computer,
  viewSwitch,
  onReadScreen,
  history,
}: TerminalToolsMenuProps) {
  const testID = "terminal-more";
  const sheet = useSheet<TerminalToolKey | TerminalView>();
  const { copy, isCopied, error } = useCopy();
  const copied = isCopied(href);
  const copyFailed = error === href;
  const options = terminalToolOptions({
    canRead: onReadScreen !== undefined,
    canToggleHistory: history !== undefined,
    historyOn: history?.on === true,
  });
  const info = terminalToolInfo({ address, coreId, folder, computer });
  const footer = copyFailed ? `${info}\nCould not copy terminal link. Please try again.` : info;

  useEffect(() => {
    if (copyFailed) AccessibilityInfo.announceForAccessibility("Could not copy terminal link");
    else if (copied) AccessibilityInfo.announceForAccessibility("Terminal link copied");
  }, [copied, copyFailed]);

  function runTool(action: TerminalToolKey) {
    if (action === "read") onReadScreen?.();
    else if (action === "history") history?.toggle();
    else copy(href);
  }

  async function present() {
    const outcome = await sheet.present();
    if (outcome.status !== "confirmed") return;
    const action = outcome.value;
    if (action === "terminal" || action === "chat") viewSwitch?.onSelect(action);
    else runTool(action);
  }

  const open = () => void present();
  const more = {
    icon: "ellipsis-horizontal",
    accessibilityLabel: "More",
    testID: `${testID}-button`,
  } as const;
  const [footerTitle = "", ...footerLines] = footer.split("\n");
  const barItem: PageHeaderItem =
    Platform.OS === "ios"
      ? {
          ...more,
          kind: "menu",
          actions: options.map(({ value, label }) => ({
            title: label,
            onPress: () => runTool(value),
          })),
          ...(viewSwitch && {
            leadingSelection: VIEW_OPTIONS.map(({ value, label, icon }) => ({
              title: label,
              icon,
              checked: value === viewSwitch.current,
              onPress: () => {
                if (value !== viewSwitch.current) viewSwitch.onSelect(value);
              },
            })),
          }),
          footer: {
            title: footerTitle,
            ...(footerLines.length > 0 && { subtitle: footerLines.join("\n") }),
          },
        }
      : { ...more, kind: "button", onPress: open };

  return {
    testID,
    open,
    barItem,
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
          beforeOptions={
            viewSwitch && (
              <View className="border-b border-line-hair pb-2">
                <Segmented
                  accessibilityLabel="View"
                  options={VIEW_OPTIONS}
                  value={viewSwitch.current}
                  onChange={(view) => {
                    if (view !== viewSwitch.current) sheet.confirm(view);
                  }}
                  testID="terminal-view"
                />
              </View>
            )
          }
        />
      </Sheet>
    ),
  };
}

export type TerminalTools = ReturnType<typeof useTerminalTools>;

/** In-content More trigger (compact landscape row): copy feedback + glass `More` button. */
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
