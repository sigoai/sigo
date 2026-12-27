import type {
  BotDocument,
  BotModelReadiness,
  BotSummary,
  OutsideConversation,
} from "@sigo/bots/contract";
import { freshStartCopy, type FreshStart, type OutsideWindow } from "@sigo/bots/headless";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { botComputerName } from "@sigo/model-access/headless";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import { ConnectorsSection } from "../connectors/connectors-section.tsx";
import { environmentKey } from "../environment/environment-api.ts";
import { useComputerClient, useEnvironmentContext } from "../environment/environment-context.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { TriggersAndAutomationsSection } from "../routines/triggers-and-automations-section.tsx";
import { AddProviderDialog } from "./add-provider/index.ts";
import { BotFreshStartDialog } from "./bot-fresh-start.tsx";
import { BotHomePanel, type BotHomeLocalTasks } from "./bot-home-panel.tsx";
import type { BotHomeView } from "./bot-home-view.ts";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { BotMigrationDialog } from "./bot-migration-dialog.tsx";
import { ChatAppsSection } from "./chat-apps-section.tsx";
import { useModelAccessOverview } from "./model-access-api.ts";
import type { useLivePreview } from "./use-live-preview.ts";

interface BotChatHomeProps {
  readonly view: BotHomeView;
  readonly onViewChange: (view: BotHomeView) => void;
  readonly onWrite: (draft?: string) => void;
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly tasks: BotHomeLocalTasks;
  readonly livePreview: ReturnType<typeof useLivePreview>;
  readonly documents: readonly BotDocument[];
  readonly outsideConversations: readonly OutsideConversation[];
  readonly savedOutside: readonly OutsideWindow[] | undefined;
  readonly modelReadiness: BotModelReadiness | undefined;
  readonly cloudUsage: CloudUsageSummary | undefined;
  readonly canReadLive: boolean;
  /** Name of the Bot's own computer while it cannot be reached. */
  readonly offlineComputer: string | undefined;
  readonly onTryAgain: () => void;
  readonly savingDocument: boolean;
  readonly updatingBot: boolean;
  readonly updatingPolicy: boolean;
  readonly deletingBot: boolean;
  readonly onShowTask: (taskId: string) => void;
  readonly onSaveDocument: SaveBotDocumentFn;
  readonly onTogglePause: () => void;
  readonly onUpdateAutonomy: (level: BotSummary["autonomyLevel"]) => void;
  readonly onDelete: () => void;
  readonly onOpenMigration: (direction: "to_cloud" | "to_local") => void;
  readonly freshStart: FreshStart;
}

export function BotChatHome({
  view,
  onViewChange,
  onWrite,
  environmentId,
  bot,
  tasks,
  livePreview,
  documents,
  outsideConversations,
  savedOutside,
  modelReadiness,
  cloudUsage,
  canReadLive,
  offlineComputer,
  onTryAgain,
  savingDocument,
  updatingBot,
  updatingPolicy,
  deletingBot,
  onShowTask,
  onSaveDocument,
  onTogglePause,
  onUpdateAutonomy,
  onDelete,
  onOpenMigration,
  freshStart,
}: BotChatHomeProps) {
  const [askingFreshStart, setAskingFreshStart] = useState(false);
  return (
    <>
      <BotHomePanel
        key={bot.id}
        modelReadiness={modelReadiness}
        environmentId={environmentId}
        bot={bot}
        tasks={tasks}
        livePreview={livePreview}
        documents={documents}
        outsideConversations={outsideConversations}
        savedOutside={savedOutside}
        savingDocument={savingDocument}
        updatingBot={updatingBot}
        updatingPolicy={updatingPolicy}
        deletingBot={deletingBot}
        view={view}
        onViewChange={onViewChange}
        onWrite={onWrite}
        onShowTask={onShowTask}
        onSaveDocument={onSaveDocument}
        onTogglePause={onTogglePause}
        onUpdateAutonomy={onUpdateAutonomy}
        onDelete={onDelete}
        onOpenMigration={onOpenMigration}
        onStartFresh={() => {
          freshStart.reset();
          setAskingFreshStart(true);
        }}
        cloudUsage={cloudUsage}
        triggersAndAutomationsSlot={
          canReadLive && (
            <TriggersAndAutomationsSection environmentId={environmentId} botId={bot.id} />
          )
        }
        connectorsSlot={
          (canReadLive || offlineComputer !== undefined) && (
            <>
              <ConnectorsSection
                environmentId={environmentId}
                bot={bot}
                offlineComputer={offlineComputer}
                onTryAgain={onTryAgain}
                request={view.tab === "settings" ? view.connectors : undefined}
                onRequestDone={() => onViewChange({ tab: "settings" })}
              />
              <BotChatApps
                environmentId={environmentId}
                bot={bot}
                offlineComputer={offlineComputer}
                onTryAgain={onTryAgain}
              />
            </>
          )
        }
      />
      {askingFreshStart && (
        <BotFreshStartDialog
          botName={bot.name}
          freshStart={freshStart}
          onClose={() => setAskingFreshStart(false)}
          onDone={() => {
            setAskingFreshStart(false);
            toast.success(freshStartCopy(bot.name).done);
          }}
        />
      )}
    </>
  );
}

function BotChatApps({
  environmentId,
  bot,
  offlineComputer,
  onTryAgain,
}: Pick<BotChatHomeProps, "environmentId" | "bot" | "offlineComputer" | "onTryAgain">) {
  const client = useComputerClient(environmentId);
  const { host } = useEnvironmentContext();
  const { projection } = useEnvironmentTopology(client, host, true);
  const key = environmentKey(client.target);
  return (
    <ChatAppsSection
      key={key}
      environmentKey={key}
      rpc={client.rpc}
      bot={bot}
      computerName={offlineComputer ?? (projection?.directory.name || "this computer")}
      offline={offlineComputer !== undefined}
      onTryAgain={onTryAgain}
    />
  );
}

interface BotChatDialogsProps {
  readonly bot: BotSummary;
  readonly environmentId: string;
  readonly canReadLive: boolean;
  readonly replaceCredentialId: string | null;
  readonly migrationDirection: "to_cloud" | "to_local" | null;
  readonly onReplaceCredentialClose: () => void;
  readonly onMigrationOpenChange: (open: boolean) => void;
}

export function BotChatDialogs({
  bot,
  environmentId,
  canReadLive,
  replaceCredentialId,
  migrationDirection,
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
