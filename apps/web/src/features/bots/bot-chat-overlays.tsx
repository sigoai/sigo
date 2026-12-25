import type {
  BotDecisionCardView,
  BotDeliveryProof,
  BotDocument,
  BotModelReadiness,
  BotSummary,
  BotTask,
} from "@sigo/bots/contract";
import { freshStartCopy, type FreshStart } from "@sigo/bots/headless";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { botComputerName } from "@sigo/model-access/headless";
import { useState, type ReactNode } from "react";

import { toast } from "../../ui/index.ts";
import {
  ConnectedServicesSection,
  RemoteMcpServerRows,
} from "../connectors/connected-services-section.tsx";
import { TriggersAndAutomationsSection } from "../routines/triggers-and-automations-section.tsx";
import { AddProviderDialog } from "./add-provider/index.ts";
import { BotFreshStartDialog } from "./bot-fresh-start.tsx";
import { BotHomePanel } from "./bot-home-panel.tsx";
import { BotHomeRightRailPortal } from "./bot-home-right-rail-portal.tsx";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { BotMigrationDialog } from "./bot-migration-dialog.tsx";
import { BotProofDiffDialog, BotProofMediaDialog } from "./bot-proof-viewers.tsx";
import { useModelAccessOverview } from "./model-access-api.ts";
import type { BotChatDiffViewer, BotChatMediaViewer } from "./use-bot-proof-viewers.ts";

interface BotChatHomeProps {
  readonly open: boolean;
  readonly insideDeskShell: boolean;
  readonly shouldMountPanel: boolean;
  readonly settingsOpen: boolean;
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly tasks: readonly BotTask[];
  readonly decisionCards: readonly BotDecisionCardView[];
  readonly proofs: readonly BotDeliveryProof[];
  readonly documents: readonly BotDocument[];
  readonly modelReadiness: BotModelReadiness | undefined;
  readonly cloudUsage: CloudUsageSummary | undefined;
  readonly canReadLive: boolean;
  readonly offlineInfo: { readonly computerName: string; readonly queuedCount: number } | undefined;
  readonly savingDocument: boolean;
  readonly updatingBot: boolean;
  readonly updatingPolicy: boolean;
  readonly deletingBot: boolean;
  readonly onSettingsOpenChange: (open: boolean) => void;
  readonly onSelectTask: (taskId: string) => void;
  readonly onOpenProofDiff: (proof: BotDeliveryProof) => void;
  readonly onOpenProofMedia: (proof: BotDeliveryProof) => void;
  readonly onOpenProofPreview: (proof: BotDeliveryProof) => void;
  readonly onSaveDocument: SaveBotDocumentFn;
  readonly onTogglePause: () => void;
  readonly onUpdateAutonomy: (level: BotSummary["autonomyLevel"]) => void;
  readonly onDelete: () => void;
  readonly onOpenMigration: (direction: "to_cloud" | "to_local") => void;
  readonly freshStart: FreshStart;
  readonly triggersAndAutomationsSlot?: ReactNode | undefined;
}

export function BotChatHome({
  open,
  insideDeskShell,
  shouldMountPanel,
  settingsOpen,
  environmentId,
  bot,
  tasks,
  decisionCards,
  proofs,
  documents,
  modelReadiness,
  cloudUsage,
  canReadLive,
  offlineInfo,
  savingDocument,
  updatingBot,
  updatingPolicy,
  deletingBot,
  onSettingsOpenChange,
  onSelectTask,
  onOpenProofDiff,
  onOpenProofMedia,
  onOpenProofPreview,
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
      <BotHomeRightRailPortal open={open} insideDeskShell={insideDeskShell}>
        {shouldMountPanel ? (
          <BotHomePanel
            key={bot.id}
            open={open}
            modelReadiness={modelReadiness}
            environmentId={environmentId}
            bot={bot}
            tasks={tasks}
            decisionCards={decisionCards}
            proofs={proofs}
            documents={documents}
            savingDocument={savingDocument}
            updatingBot={updatingBot}
            updatingPolicy={updatingPolicy}
            deletingBot={deletingBot}
            settingsOpen={settingsOpen}
            onSettingsOpenChange={onSettingsOpenChange}
            onSelectTask={onSelectTask}
            onOpenProofDiff={onOpenProofDiff}
            onOpenProofMedia={onOpenProofMedia}
            onOpenProofPreview={onOpenProofPreview}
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
            offlineInfo={offlineInfo}
            triggersAndAutomationsSlot={
              canReadLive && (
                <TriggersAndAutomationsSection
                  environmentId={environmentId}
                  botId={bot.id}
                  botName={bot.name}
                />
              )
            }
            connectedServicesSlot={
              canReadLive && (
                <ConnectedServicesSection environmentId={environmentId} botId={bot.id} />
              )
            }
            remoteMcpServersSlot={
              canReadLive && <RemoteMcpServerRows environmentId={environmentId} botId={bot.id} />
            }
          />
        ) : null}
      </BotHomeRightRailPortal>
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

interface BotChatDialogsProps {
  readonly bot: BotSummary;
  readonly environmentId: string;
  readonly canReadLive: boolean;
  readonly replaceCredentialId: string | null;
  readonly migrationDirection: "to_cloud" | "to_local" | null;
  readonly diffViewer: BotChatDiffViewer | undefined;
  readonly mediaViewer: BotChatMediaViewer | undefined;
  readonly onReplaceCredentialClose: () => void;
  readonly onMigrationOpenChange: (open: boolean) => void;
  readonly onDiffOpenChange: (open: boolean) => void;
  readonly onDiffRetry: () => void;
  readonly onMediaOpenChange: (open: boolean) => void;
}

export function BotChatDialogs({
  bot,
  environmentId,
  canReadLive,
  replaceCredentialId,
  migrationDirection,
  diffViewer,
  mediaViewer,
  onReplaceCredentialClose,
  onMigrationOpenChange,
  onDiffOpenChange,
  onDiffRetry,
  onMediaOpenChange,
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

      <BotProofDiffDialog
        open={diffViewer !== undefined}
        data={diffViewer?.data}
        initialFilePath={diffViewer?.initialFilePath}
        loading={diffViewer?.loading}
        error={diffViewer?.error}
        onRetry={diffViewer ? onDiffRetry : undefined}
        onOpenChange={onDiffOpenChange}
      />

      <BotProofMediaDialog
        open={mediaViewer !== undefined}
        title={mediaViewer?.title ?? ""}
        media={mediaViewer?.media ?? []}
        initialMediaId={mediaViewer?.initialMediaId}
        onOpenChange={onMediaOpenChange}
      />
    </>
  );
}
