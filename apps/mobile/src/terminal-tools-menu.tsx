import { useEffect } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";

import type { LoanAction } from "./lending/lending-context.ts";
import type { PageHeaderItem, PageHeaderMenuAction } from "./page-header/page-header.ts";
import {
  terminalToolInfo,
  terminalToolOptions,
  type TerminalToolKey,
  type TerminalView,
} from "./terminal-tools.ts";
import {
  ChoiceSheet,
  type ChoiceOption,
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

export interface TerminalDestinations {
  readonly changes: { readonly count?: number | undefined; readonly open: () => void };
  readonly panes?: { readonly count: number; readonly open: () => void } | undefined;
  /** Lends the terminal to a Bot, or takes it back. */
  readonly loan?: LoanAction | undefined;
}

type MenuChoice = TerminalToolKey | TerminalView | "changes" | "settings" | "panes" | "loan";

const SETTINGS_ROW = {
  value: "settings",
  label: "Model and limits",
  icon: "options-outline",
} as const satisfies ChoiceOption<MenuChoice>;

interface TerminalToolsMenuProps {
  readonly address: string;
  readonly coreId: string;
  readonly href: string;
  readonly terminalId: string | undefined;
  readonly folder: string | undefined;
  readonly computer: string | undefined;
  readonly viewSwitch?: TerminalViewSwitch | undefined;
  readonly destinations?: TerminalDestinations | undefined;
  /** Chat, when the agent has settings or limits to show. */
  readonly onSettings?: (() => void) | undefined;
  readonly onReadScreen?: (() => void) | undefined;
  readonly history?: { readonly on: boolean; readonly toggle: () => void } | undefined;
}

/** Native iOS header menu with a sheet fallback for Android and the compact landscape trigger. */
export function useTerminalTools({
  address,
  coreId,
  href,
  terminalId,
  folder,
  computer,
  viewSwitch,
  destinations,
  onSettings,
  onReadScreen,
  history,
}: TerminalToolsMenuProps) {
  const testID = "terminal-more";
  const sheet = useSheet<MenuChoice>();
  const { copy, isCopied, error } = useCopy();
  const copyTarget = (value: string | null) =>
    value === href ? "link" : terminalId !== undefined && value === terminalId ? "ID" : undefined;
  const failedTarget = copyTarget(error);
  const copiedTarget = copyTarget(
    isCopied(href) ? href : terminalId && isCopied(terminalId) ? terminalId : null,
  );
  const copyError = failedTarget && `Could not copy terminal ${failedTarget}`;
  const announcement = copyError ?? (copiedTarget && `Terminal ${copiedTarget} copied`);
  const iosDestinations = Platform.OS === "ios" ? destinations : undefined;
  const tools = terminalToolOptions({
    canRead: onReadScreen !== undefined,
    canToggleHistory: history !== undefined,
    historyOn: history?.on === true,
    terminalId,
  });
  const info = terminalToolInfo({ address, coreId, folder, computer });
  const copyFailure = copyError && `${copyError}. Please try again.`;
  const footer = iosDestinations ? copyFailure : copyFailure ? `${info}\n${copyFailure}` : info;
  const fileCount = iosDestinations?.changes.count;
  const changesCount =
    fileCount === undefined ? undefined : `${fileCount} ${fileCount === 1 ? "file" : "files"}`;
  const settingsRows = onSettings ? [SETTINGS_ROW] : [];
  const destinationsRows: ChoiceOption<MenuChoice>[] = iosDestinations
    ? [
        {
          value: "changes",
          label: "Changes",
          icon: "git-compare-outline",
          ...(changesCount !== undefined && { description: changesCount }),
        },
        ...settingsRows,
        ...(iosDestinations.panes
          ? [
              {
                value: "panes" as const,
                label: "Panes",
                icon: "grid-outline" as const,
                description: String(iosDestinations.panes.count),
              },
            ]
          : []),
      ]
    : [];
  const copyRows = tools.filter(({ value }) => value === "copy-id" || value === "copy");
  const loan = destinations?.loan;
  const loanRows: ChoiceOption<MenuChoice>[] = loan
    ? [{ value: "loan", label: loan.label, icon: "enter-outline" }]
    : [];
  const primaryRows = iosDestinations
    ? [...destinationsRows, ...loanRows]
    : [
        ...settingsRows,
        ...loanRows,
        ...tools.filter(({ value }) => value === "read" || value === "history"),
      ];
  const options = [
    ...primaryRows,
    ...copyRows.map((row, index) =>
      index === 0 && primaryRows.length > 0 ? { ...row, separatorBefore: true } : row,
    ),
  ];

  function menuAction(row: ChoiceOption<MenuChoice>): PageHeaderMenuAction {
    const subtitle = row.detail ?? row.description;
    return {
      title: row.label,
      onPress: () => run(row.value),
      ...(row.icon !== undefined && { icon: row.icon }),
      ...(subtitle !== undefined && { subtitle }),
    };
  }

  useEffect(() => {
    if (announcement) AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement]);

  function run(action: MenuChoice) {
    switch (action) {
      case "terminal":
      case "chat":
        viewSwitch?.onSelect(action);
        break;
      case "changes":
        iosDestinations?.changes.open();
        break;
      case "settings":
        onSettings?.();
        break;
      case "panes":
        iosDestinations?.panes?.open();
        break;
      case "loan":
        loan?.run();
        break;
      case "read":
        onReadScreen?.();
        break;
      case "history":
        history?.toggle();
        break;
      case "copy-id":
        if (terminalId !== undefined) copy(terminalId);
        break;
      case "copy":
        copy(href);
        break;
    }
  }

  async function present() {
    const outcome = await sheet.present();
    if (outcome.status === "confirmed") run(outcome.value);
  }

  const open = () => void present();
  const more = {
    icon: "ellipsis-horizontal",
    accessibilityLabel: "More",
    testID: `${testID}-button`,
  } as const;
  const [footerTitle = "", ...footerLines] = footer?.split("\n") ?? [];
  const barItem: PageHeaderItem =
    Platform.OS === "ios"
      ? {
          ...more,
          kind: "menu",
          actions: primaryRows.map(menuAction),
          trailingActions: copyRows.map(menuAction),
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
          ...(footer !== undefined && {
            footer: {
              title: footerTitle,
              ...(footerLines.length > 0 && { subtitle: footerLines.join("\n") }),
            },
          }),
        }
      : { ...more, kind: "button", onPress: open };

  return {
    testID,
    open,
    barItem,
    feedback: copyError ? (
      <Tag tone="destructive">{copyError}</Tag>
    ) : announcement ? (
      <Tag tone="success">{announcement}</Tag>
    ) : null,
    sheet: (
      <Sheet controller={sheet} testID={`${testID}-sheet`}>
        <ChoiceSheet<MenuChoice>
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
