// `Settings` of a Bot (IOSBotChat `settings`, decision 0255): each row is a word with its
// answer, and under them what to do with the Bot itself.
import {
  ANSWERING_TITLE,
  answeringLevels,
  type BotModelReadiness,
  type BotSummary,
} from "@sigo/bots/contract";
import type { FreshStart } from "@sigo/bots/headless";
import {
  botComputerName,
  botModelChoice,
  modelAccessOverviewQueryOptions,
} from "@sigo/model-access/headless";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";

import { relayConnectionFor } from "../environment/relay.ts";
import { SettingsGroup, SettingsRow, useConfirmDestructive, useSheet } from "../ui/index.ts";
import { BotFreshStartSheet } from "./bot-fresh-start-sheet.tsx";
import { HomeProblem, HomeText } from "./bot-home-parts.tsx";
import { ChatAppsRow } from "./chat-apps-page.tsx";
import { ConnectorsRow, type ConnectorsTarget } from "./connectors/connectors-sheet.tsx";
import type { BotHomeView } from "./use-bot-home.ts";
import { useRefetchOnReadinessPush } from "./use-discovery-refresh.ts";

export interface BotHomeSettingsProps {
  readonly place: Omit<ConnectorsTarget, "bot">;
  readonly bot: BotSummary;
  readonly modelReadiness: BotModelReadiness | undefined;
  readonly freshStart: FreshStart;
  readonly onFreshStarted: () => void;
  readonly onTogglePause: () => Promise<void>;
  /** Leaves the Bot at once; the list says how it went. */
  readonly onDeleteBot: () => void;
  readonly onTryAgain: () => void;
  readonly onOpen: (view: BotHomeView) => void;
}

export function BotHomeSettings({
  place,
  bot,
  modelReadiness,
  freshStart,
  onFreshStarted,
  onTogglePause,
  onDeleteBot,
  onOpen,
}: BotHomeSettingsProps) {
  const { name } = bot;
  const freshSheet = useSheet();
  const confirm = useConfirmDestructive();
  /** What did not work, such as `Not paused.`. */
  const [failure, setFailure] = useState<string>();
  const paused = bot.status === "paused";

  async function change(failed: string, action: () => Promise<void>) {
    setFailure(undefined);
    try {
      await action();
    } catch {
      setFailure(failed);
    }
  }

  return (
    <View testID="bot-home-settings" className="gap-5">
      <SettingsGroup onSheet>
        <ModelRow place={place} bot={bot} modelReadiness={modelReadiness} onOpen={onOpen} />
        <SettingsRow
          testID="bot-asks-row"
          accessibilityRole="button"
          label={ANSWERING_TITLE}
          value={answeringLevels(name).find(({ id }) => id === bot.autonomyLevel)?.label}
          chevron
          onPress={() => onOpen({ page: "asks" })}
        />
        <ConnectorsRow {...place} bot={bot} />
        <ChatAppsRow place={place} bot={bot} onOpen={() => onOpen({ page: "chatApps" })} />
      </SettingsGroup>
      <SettingsGroup onSheet>
        <SettingsRow
          testID="bot-pause-button"
          accessibilityRole="button"
          label={paused ? "Resume" : "Pause"}
          onPress={() => void change(paused ? "Not resumed." : "Not paused.", onTogglePause)}
        />
        <SettingsRow
          testID="bot-fresh-start-button"
          accessibilityRole="button"
          label={"Start fresh\u2026"}
          onPress={() => {
            // Why an earlier try did not work says nothing about this one.
            freshStart.reset();
            void freshSheet.present();
          }}
        />
        <SettingsRow
          testID="bot-delete-button"
          accessibilityRole="button"
          label={"Delete\u2026"}
          destructive
          onPress={() =>
            confirm({
              title: `Delete ${name}?`,
              message: `Its Tasks are assigned to you. Work in progress continues. This removes ${name} with its conversation, its rules and what it has learned. It cannot be undone.`,
              confirmLabel: "Delete",
              onConfirm: onDeleteBot,
            })
          }
        />
      </SettingsGroup>
      {failure !== undefined && (
        <HomeProblem>{`${failure} Check the connection to ${name} and try again.`}</HomeProblem>
      )}
      <HomeText>{`Where ${name} runs is set on your computer.`}</HomeText>
      <BotFreshStartSheet
        controller={freshSheet}
        botName={name}
        freshStart={freshStart}
        onDone={() => {
          freshSheet.cancel();
          onFreshStarted();
        }}
      />
    </View>
  );
}

function ModelRow({
  place: { service, environmentId },
  bot,
  modelReadiness,
  onOpen,
}: Pick<BotHomeSettingsProps, "place" | "bot" | "modelReadiness" | "onOpen">) {
  const { id, rpc } = relayConnectionFor(service, environmentId);
  const { data, refetch } = useQuery(modelAccessOverviewQueryOptions(id, rpc, bot.id));
  useRefetchOnReadinessPush(modelReadiness, refetch);
  const choice = data && botModelChoice(data, botComputerName(bot.runtime));
  return (
    <SettingsRow
      last={false}
      testID="bot-model-row"
      accessibilityRole="button"
      label="Model"
      {...(choice?.problem !== undefined && {
        sub: <Text className="text-body text-danger">{choice.problem}</Text>,
      })}
      {...(choice && { value: choice.value })}
      chevron
      onPress={() => onOpen({ page: "model" })}
    />
  );
}
