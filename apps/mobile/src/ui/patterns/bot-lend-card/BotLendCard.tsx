// What a Bot shows in its conversation about terminals that it looks after (board BotLendCard, decision 0209).
// None of it asks for something, so only `Save` is a filled button.
import type { LendTaskView, LentTerminal, ProposalView } from "@sigo/bots/contract";
import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { AgentMark } from "../../primitives/agent-mark/AgentMark.tsx";
import { Button } from "../../primitives/button/Button.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { WorkingText } from "../../primitives/working-text/WorkingText.tsx";
import { CardOffline } from "./CardOffline.tsx";
import { LendTaskFields, type SaveLendTask } from "./LendTaskFields.tsx";

function Surface({
  label,
  testID,
  children,
}: {
  readonly label: string;
  readonly testID: string;
  readonly children: ReactNode;
}) {
  return (
    <View
      testID={testID}
      accessibilityLabel={label}
      className="rounded-3xl bg-surface-card px-[18px] pb-[18px] pt-4"
    >
      {children}
    </View>
  );
}

function Title({ children }: { readonly children: string }) {
  return (
    <Text accessibilityRole="header" className="text-title-lg font-semibold text-fg">
      {children}
    </Text>
  );
}

/** Terminals that a Bot offers to look after. Nothing is lent until the person presses `Lend`. */
export function LendProposalCard({
  view,
  onLend,
  onDismiss,
  onNewTerminal,
}: {
  readonly view: ProposalView;
  readonly onLend: (terminal: LentTerminal) => void;
  readonly onDismiss: () => void;
  readonly onNewTerminal: () => void;
}) {
  if (view.kind === "settled")
    return (
      <Text testID="bot-lend-settled" className="text-body text-fg-muted">
        <Text className="font-medium">Lent</Text>
        {` ${view.title} `}
        <Text className="text-label">{view.note}</Text>
      </Text>
    );
  return (
    <Surface label={view.title} testID="bot-lend-proposal">
      <Title>{view.title}</Title>
      <Text className="mt-1.5 text-title text-fg-muted">{view.about}</Text>
      {view.kind === "none" ? (
        <Button
          full
          variant="secondary"
          className="mt-4"
          testID="bot-lend-new-terminal"
          onPress={onNewTerminal}
        >
          New terminal…
        </Button>
      ) : (
        <>
          <View className="mt-2.5">
            {view.rows.map((row) => (
              <View
                key={row.key}
                className={`flex-row gap-3.5 py-[11px] ${row.note || row.problem ? "items-start" : "items-center"}`}
              >
                <AgentMark agent={row.agent} />
                <View className="min-w-0 flex-1">
                  <Text className="text-title font-medium text-fg">{row.title}</Text>
                  {row.place !== "" && <Text className="text-body text-fg-muted">{row.place}</Text>}
                  {row.note !== undefined && <Text className="text-body text-fg">{row.note}</Text>}
                  {row.problem !== undefined && (
                    <Text accessibilityRole="alert" className="text-body text-danger">
                      {row.problem}
                    </Text>
                  )}
                </View>
                <Button
                  size="regular"
                  variant="secondary"
                  disabled={row.off}
                  accessibilityLabel={`Lend ${row.title}`}
                  testID={`bot-lend-row-${row.terminal.terminalId}`}
                  onPress={() => onLend(row.terminal)}
                >
                  Lend
                </Button>
              </View>
            ))}
          </View>
          {view.others !== undefined && (
            <Text className="mt-3.5 text-body text-fg-muted">{view.others}</Text>
          )}
          {view.offline !== undefined && <CardOffline text={view.offline} />}
          <Button
            full
            variant="ghost"
            className="mt-3"
            disabled={view.offline !== undefined}
            testID="bot-lend-dismiss"
            onPress={onDismiss}
          >
            None of these
          </Button>
        </>
      )}
    </Surface>
  );
}

export interface LendTaskCardProps {
  readonly view: LendTaskView;
  readonly onSave: SaveLendTask;
  readonly onTakeBack: () => void;
  readonly onOpenTerminal: () => void;
  readonly onLendAgain: () => void;
  readonly onCancelTask: () => void;
}

/** The Task that a Bot wrote from the conversation in a Lent terminal. It can be changed any time. */
export function LendTaskCard({
  view,
  onSave,
  onTakeBack,
  onOpenTerminal,
  onLendAgain,
  onCancelTask,
}: LendTaskCardProps) {
  const colors = useThemeColors();
  const [editing, setEditing] = useState(false);
  const off = view.offline !== undefined;
  const action = (label: string, testID: string, onPress: () => void) => (
    <Button full variant="secondary" disabled={off} testID={testID} onPress={onPress}>
      {label}
    </Button>
  );
  return (
    <Surface
      label={`Task: ${view.phase === "reading" ? view.what : view.title}`}
      testID="bot-lend-task"
    >
      <View className="flex-row items-center gap-2">
        <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg-muted">
          {view.what}
        </Text>
        <Text className="text-label text-fg-muted">{view.time}</Text>
      </View>
      {editing ? (
        <LendTaskFields view={view} onSave={onSave} onDone={() => setEditing(false)} />
      ) : (
        <>
          {view.phase === "reading" ? (
            <View className="mt-3" accessibilityLiveRegion="polite">
              <WorkingText>Reading the conversation</WorkingText>
            </View>
          ) : (
            <View className="mt-3">
              <Title>{view.title}</Title>
              {view.about !== "" && (
                <Text className="mt-1.5 text-title text-fg-muted">{view.about}</Text>
              )}
              {view.checks.length > 0 && (
                <>
                  <Text className="mb-1 mt-4 text-label font-medium text-fg-muted">Done when</Text>
                  {[...new Set(view.checks)].map((check) => (
                    <View key={check} className="flex-row items-start gap-3 py-1.5">
                      <View className="mt-[3px]">
                        <Icon
                          accessible={false}
                          name="ellipse-outline"
                          size={16}
                          color={colors.fgSubtle}
                        />
                      </View>
                      <Text className="min-w-0 flex-1 text-title text-fg">{check}</Text>
                    </View>
                  ))}
                </>
              )}
            </View>
          )}
          {view.says !== undefined && (
            <Text accessibilityLiveRegion="polite" className="mt-3.5 text-body text-fg-muted">
              {view.says}
            </Text>
          )}
          {view.offline !== undefined && <CardOffline text={view.offline} />}
          <View className="gap-2 pt-4">
            {view.phase === "taken_back" ? (
              <>
                {action("Lend again…", "bot-lend-again", onLendAgain)}
                {action("Cancel Task…", "bot-lend-cancel-task", onCancelTask)}
              </>
            ) : (
              <>
                {view.phase === "written" &&
                  action("Edit", "bot-lend-edit", () => setEditing(true))}
                {action("Take back", "bot-lend-take-back", onTakeBack)}
              </>
            )}
            <Button full variant="ghost" testID="bot-lend-open-terminal" onPress={onOpenTerminal}>
              Open terminal
            </Button>
          </View>
        </>
      )}
    </Surface>
  );
}
