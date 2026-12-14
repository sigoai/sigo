import type {
  BotDecisionCardView,
  BotDeliveryProof,
  BotDocument,
  BotDocumentKind,
  BotModelReadiness,
  BotSummary,
  BotTask,
} from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import type { ReactNode } from "react";

import {
  ConnectedServicesSection,
  RemoteMcpServerRows,
} from "../connectors/connected-services-section.tsx";
import { TriggersAndAutomationsSection } from "../routines/triggers-and-automations-section.tsx";
import { BotHomePanel } from "./bot-home-panel.tsx";
import { BotMigrationDialog } from "./bot-migration-dialog.tsx";
import { BotProofDiffDialog, BotProofMediaDialog } from "./bot-proof-viewers.tsx";
import type { BotChatDiffViewer, BotChatMediaViewer } from "./use-bot-proof-viewers.ts";

interface BotChatHomeProps {
  readonly open: boolean;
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
  readonly onClose: () => void;
  readonly onSettingsOpenChange: (open: boolean) => void;
  readonly onSelectTask: (taskId: string) => void;
  readonly onOpenProofDiff: (proof: BotDeliveryProof) => void;
  readonly onOpenProofMedia: (proof: BotDeliveryProof) => void;
  readonly onOpenProofPreview: (proof: BotDeliveryProof) => void;
  readonly onSaveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  readonly onTogglePause: () => void;
  readonly onUpdateAutonomy: (level: BotSummary["autonomyLevel"]) => void;
  readonly onDelete: () => void;
  readonly onOpenMigration: (direction: "to_cloud" | "to_local") => void;
  readonly triggersAndAutomationsSlot?: ReactNode | undefined;
}

export function BotChatHome({
  open,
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
  onClose,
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
}: BotChatHomeProps) {
  if (!open) return null;
  return (
    <BotHomePanel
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
      onClose={onClose}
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
        canReadLive && <ConnectedServicesSection environmentId={environmentId} botId={bot.id} />
      }
      remoteMcpServersSlot={
        canReadLive && <RemoteMcpServerRows environmentId={environmentId} botId={bot.id} />
      }
    />
  );
}

interface BotChatDialogsProps {
  readonly bot: BotSummary;
  readonly environmentId: string;
  readonly migrationDirection: "to_cloud" | "to_local" | null;
  readonly diffViewer: BotChatDiffViewer | undefined;
  readonly mediaViewer: BotChatMediaViewer | undefined;
  readonly onMigrationOpenChange: (open: boolean) => void;
  readonly onDiffOpenChange: (open: boolean) => void;
  readonly onDiffRetry: () => void;
  readonly onMediaOpenChange: (open: boolean) => void;
}

export function BotChatDialogs({
  bot,
  environmentId,
  migrationDirection,
  diffViewer,
  mediaViewer,
  onMigrationOpenChange,
  onDiffOpenChange,
  onDiffRetry,
  onMediaOpenChange,
}: BotChatDialogsProps) {
  return (
    <>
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
