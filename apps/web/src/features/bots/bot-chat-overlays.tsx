import type { BotSummary } from "@sigo/bots/contract";
import { freshStartCopy, type FreshStart, type FreshStartPlace } from "@sigo/bots/headless";
import { botComputerName } from "@sigo/model-access/headless";

import { toast } from "../../ui/index.ts";
import { AddProviderDialog } from "./add-provider/index.ts";
import { BotConversationDeleteDialog } from "./bot-conversation-delete-dialog.tsx";
import type { BotConversationActions } from "./bot-conversation-menu.tsx";
import { BotFreshStartDialog } from "./bot-fresh-start.tsx";
import { BotMigrationDialog } from "./bot-migration-dialog.tsx";
import { useModelAccessOverview } from "./model-access-api.ts";

interface BotChatDialogsProps {
  readonly bot: BotSummary;
  readonly environmentId: string;
  readonly canReadLive: boolean;
  readonly replaceCredentialId: string | null;
  readonly migrationDirection: "to_cloud" | "to_local" | null;
  /** What the owner does with a Side conversation; the question before a delete is asked here. */
  readonly changes: BotConversationActions | undefined;
  /** The question before a fresh start (decision 0205), while it is asked. */
  readonly freshStart:
    | {
        readonly state: FreshStart;
        readonly place: FreshStartPlace;
        readonly answers: boolean;
        readonly onClose: () => void;
      }
    | undefined;
  readonly onReplaceCredentialClose: () => void;
  readonly onMigrationClose: () => void;
}

export function BotChatDialogs({
  bot,
  environmentId,
  canReadLive,
  replaceCredentialId,
  migrationDirection,
  changes,
  freshStart,
  onReplaceCredentialClose,
  onMigrationClose,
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

      {freshStart && (
        <BotFreshStartDialog
          botName={bot.name}
          place={freshStart.place}
          freshStart={freshStart.state}
          onClose={freshStart.onClose}
          onDone={() => {
            freshStart.onClose();
            if (!freshStart.answers) toast.success(freshStartCopy(bot.name, freshStart.place).done);
          }}
        />
      )}

      <BotConversationDeleteDialog botName={bot.name} changes={changes} />

      <BotMigrationDialog
        open={migrationDirection !== null}
        onOpenChange={(open) => !open && onMigrationClose()}
        bot={bot}
        sourceEnvironmentId={environmentId}
        direction={migrationDirection ?? (bot.runtime === "cloud" ? "to_local" : "to_cloud")}
      />
    </>
  );
}
