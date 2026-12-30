// What a Bot shows in its conversation about terminals that it looks after (board BotLendCard, decision 0209).
import type { LendTaskView, LentTerminal, OpenProposalView } from "@sigo/bots/contract";
import type { SaveTaskWords } from "@sigo/bots/headless";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { AgentMark } from "../../primitives/agent-mark/AgentMark.tsx";
import { Button } from "../../primitives/button/Button.tsx";
import { WorkingText } from "../../primitives/working-text/WorkingText.tsx";
import {
  CardActions,
  CardButton,
  CardEffect,
  CardQuietButton,
  CardSurface,
  CardText,
  CardTitle,
} from "../review-card/cardParts.tsx";
import { CardOffline } from "./CardOffline.tsx";
import { Surface, TaskWords } from "./lendCardParts.tsx";
import { TaskFields } from "./TaskFields.tsx";

export interface LendProposalCardProps {
  readonly view: OpenProposalView;
  readonly onLend: (terminal: LentTerminal) => void;
  readonly onDismiss: () => void;
  readonly onNewTerminal: () => void;
}

/**
 * Terminals that a Bot offers to look after, in the card at the bottom of the conversation. Nothing is lent until the
 * person presses a row.
 */
export function LendProposalCard({
  view,
  onLend,
  onDismiss,
  onNewTerminal,
}: LendProposalCardProps) {
  return (
    <CardSurface label={view.title} place="bottom" testID="bot-lend-proposal">
      <CardTitle>{view.title}</CardTitle>
      <CardText>{view.about}</CardText>
      {view.kind === "none" ? (
        <CardActions row>
          <CardButton tone="primary" testID="bot-lend-new-terminal" onPress={onNewTerminal}>
            {"New terminal\u2026"}
          </CardButton>
          <CardButton tone="secondary" testID="bot-lend-dismiss" onPress={onDismiss}>
            Not now
          </CardButton>
        </CardActions>
      ) : (
        <>
          <View className="-mx-[18px] mt-3">
            {view.rows.map((row) => (
              <Pressable
                key={row.key}
                accessibilityRole="button"
                accessibilityLabel={`Lend ${row.title}`}
                accessibilityHint={[row.place, row.note, row.problem].filter(Boolean).join(". ")}
                accessibilityState={{ disabled: row.off }}
                disabled={row.off}
                testID={`bot-lend-row-${row.terminal.terminalId}`}
                onPress={() => onLend(row.terminal)}
                className="active:bg-fill-selected"
              >
                <View className="mx-[18px] h-[0.5px] bg-line-hair" />
                <View className="flex-row items-start gap-3 px-[18px] py-3">
                  <AgentMark agent={row.agent} />
                  <View className="min-w-0 flex-1">
                    <Text className={`text-callout ${row.off ? "text-fg-disabled" : "text-fg"}`}>
                      <Text className="font-medium">{row.title}</Text>
                      <Text className="text-body text-fg-muted">{`  ${row.place}`}</Text>
                    </Text>
                    {row.note !== undefined && (
                      <Text className="text-body text-fg-muted">{row.note}</Text>
                    )}
                    {row.problem !== undefined && (
                      <Text accessibilityRole="alert" className="text-body text-danger">
                        {row.problem}
                      </Text>
                    )}
                  </View>
                </View>
              </Pressable>
            ))}
          </View>
          {view.others !== undefined && <CardEffect>{view.others}</CardEffect>}
          {view.offline !== undefined && <CardOffline text={view.offline} />}
          <View className="-mb-2.5 mt-1">
            <CardQuietButton
              disabled={view.offline !== undefined}
              testID="bot-lend-dismiss"
              onPress={onDismiss}
            >
              None of these
            </CardQuietButton>
          </View>
        </>
      )}
    </CardSurface>
  );
}

/** The line in the text that is left of a proposal. */
export function LentLine({ title, note }: { readonly title: string; readonly note: string }) {
  return (
    <Text testID="bot-lend-settled" className="px-[16px] text-body text-fg-muted">
      <Text className="font-medium">Lent</Text>
      {` ${title} `}
      <Text className="text-label">{note}</Text>
    </Text>
  );
}

export interface LendTaskCardProps {
  readonly view: LendTaskView;
  readonly onSave: SaveTaskWords;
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
        <TaskFields view={view} onSave={onSave} onDone={() => setEditing(false)} />
      ) : (
        <>
          {view.phase === "reading" ? (
            <View className="mt-3" accessibilityLiveRegion="polite">
              <WorkingText>Reading the conversation</WorkingText>
            </View>
          ) : (
            <TaskWords view={view} />
          )}
          {view.says !== undefined && (
            <Text accessibilityLiveRegion="polite" className="mt-3.5 text-body text-fg-muted">
              {view.says}
            </Text>
          )}
          {view.offline !== undefined && <CardOffline text={view.offline} />}
          <View className="gap-2 pt-4">
            {view.phase === "ended" ? (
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
