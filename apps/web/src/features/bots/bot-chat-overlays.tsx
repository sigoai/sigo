import type { BotSummary } from "@sigo/bots/contract";
import { freshStartCopy, type FreshStart, type FreshStartPlace } from "@sigo/bots/headless";
import { botComputerName } from "@sigo/model-access/headless";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import { AddProviderDialog } from "./add-provider/index.ts";
import { BotConversationDeleteDialog } from "./bot-conversation-delete-dialog.tsx";
import type { BotConversationActions } from "./bot-conversation-menu.tsx";
import { BotFreshStartDialog } from "./bot-fresh-start.tsx";
import { BotHomePanel, type BotHomePanelProps } from "./bot-home-panel.tsx";
import { BotMigrationDialog } from "./bot-migration-dialog.tsx";
import { useModelAccessOverview } from "./model-access-api.ts";

/** The panel beside the conversation, with the question before a fresh start (decision 0205). */
export function BotChatHome({
  freshStart,
  freshStartPlace,
  ...props
}: Omit<BotHomePanelProps, "onStartFresh"> & {
  /** Of the conversation that stands beside the panel. */
  readonly freshStart: FreshStart;
  readonly freshStartPlace: FreshStartPlace;
}) {
  const { bot } = props;
  const [askingFreshStart, setAskingFreshStart] = useState(false);
  return (
    <>
      <BotHomePanel
        {...props}
        onStartFresh={() => {
          freshStart.reset();
          setAskingFreshStart(true);
        }}
      />
      {askingFreshStart && (
        <BotFreshStartDialog
          botName={bot.name}
          place={freshStartPlace}
          freshStart={freshStart}
          onClose={() => setAskingFreshStart(false)}
          onDone={() => {
            setAskingFreshStart(false);
            toast.success(freshStartCopy(bot.name, freshStartPlace).done);
          }}
        />
      )}
    </>
  );
}

interface BotChatDialogsProps {
  readonly bot: BotSummary;
  readonly environmentId: string;
  readonly canReadLive: boolean;
  readonly replaceCredentialId: string | null;
  readonly migrationDirection: "to_cloud" | "to_local" | null;
  /** What the owner does with a Side conversation; the question before a delete is asked here. */
  readonly changes: BotConversationActions | undefined;
  readonly onReplaceCredentialClose: () => void;
  readonly onMigrationOpenChange: (open: boolean) => void;
}

export function BotChatDialogs({
  bot,
  environmentId,
  canReadLive,
  replaceCredentialId,
  migrationDirection,
  changes,
  onReplaceCredentialClose,
  onMigrationOpenChange,
}: BotChatDialogsProps) {
  const replaceOverview = useModelAccessOverview(
    environmentId,
    bot.id,
    canReadLive && replaceCredentialId !== null,
  );
  const replaceTarget =
    replaceCredentialId !== null
      ? replaceOverview.data?.credentials.find((candidate) => candidate.id === replaceCredentialId)
      : undefined;
  const replaceListedProviderId =
    replaceTarget && replaceTarget.provider !== "custom" ? replaceTarget.provider : undefined;

  return (
    <>
      {replaceCredentialId !== null && replaceOverview.data !== undefined && (
        <AddProviderDialog
          open
          onOpenChange={(open) => {
            if (!open) onReplaceCredentialClose();
          }}
          environmentId={environmentId}
          computerName={botComputerName(bot.runtime)}
          botId={bot.id}
          botName={bot.name}
          codingPlans={replaceOverview.data.codingPlans}
          credentials={replaceOverview.data.credentials}
          bots={[{ id: bot.id, name: bot.name }]}
          botModels={replaceOverview.data.botModels}
          initialStep={replaceListedProviderId ? "replace" : "list"}
          initialProviderId={replaceListedProviderId}
          initialCredentialId={replaceListedProviderId ? replaceTarget?.id : undefined}
        />
      )}

      <BotConversationDeleteDialog botName={bot.name} changes={changes} />

      <BotMigrationDialog
        open={migrationDirection !== null}
        onOpenChange={onMigrationOpenChange}
        bot={bot}
        sourceEnvironmentId={environmentId}
        direction={migrationDirection ?? (bot.runtime === "cloud" ? "to_local" : "to_cloud")}
      />
    </>
  );
}
