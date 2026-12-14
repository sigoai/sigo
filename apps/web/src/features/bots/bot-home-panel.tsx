import {
  type BotAutonomyLevel,
  type BotDecisionCardView,
  type BotDeliveryProof,
  type BotDocument,
  type BotDocumentKind,
  type BotModelReadiness,
  type BotSummary,
  type BotTask,
} from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { remainingQuotaPercent } from "@sigo/cloud-environments/headless";
import { ArrowLeft, Settings, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  BotAvatar,
  Button,
  cn,
} from "../../ui/index.ts";
import { BotHomeMaterialsTab } from "./bot-home-materials.tsx";
import { BotHomeTasksTab } from "./bot-home-tasks.tsx";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { BotSettingsView } from "./bot-settings-view.tsx";

type HomeTab = "tasks" | "materials";

const EMPTY_DECISION_CARDS: readonly BotDecisionCardView[] = [];
const EMPTY_PROOFS: readonly BotDeliveryProof[] = [];

const HEADER_BUTTON_CLASS =
  "grid size-row-dense cursor-pointer place-items-center rounded-capsule border-0 bg-transparent transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus";

/**
 * Collapsible right-hand Bot home panel (DeskBotChat board, Decision 0051).
 * Hosts the grouped Tasks tab (`Needs you`, `In progress`, `Planned`, folded `Done N`),
 * Materials tab (viewing and editing SOUL.md & MEMORY.md), and the Bot settings view
 * (`BotSettingsView`; pause/resume and delete with confirmation live in its More menu).
 */
export function BotHomePanel({
  environmentId,
  bot,
  tasks,
  decisionCards = EMPTY_DECISION_CARDS,
  proofs = EMPTY_PROOFS,
  documents,
  savingDocument,
  updatingBot,
  updatingPolicy,
  deletingBot,
  onClose,
  onSelectTask,
  onOpenProofDiff,
  onOpenProofMedia,
  onOpenProofPreview,
  onSaveDocument,
  onTogglePause,
  onUpdateAutonomy,
  onDelete,
  onOpenMigration,
  cloudUsage,
  offlineInfo,
  settingsOpen: settingsOpenProp,
  onSettingsOpenChange,
  triggersAndAutomationsSlot,
  connectedServicesSlot,
  remoteMcpServersSlot,
  initialSettingsOpen = false,
  modelReadiness,
}: {
  environmentId: string;
  bot: BotSummary;
  /** Model readiness pushed on the Bot stream (ADR-0057). */
  modelReadiness?: BotModelReadiness | undefined;
  tasks: readonly BotTask[];
  decisionCards?: readonly BotDecisionCardView[];
  proofs?: readonly BotDeliveryProof[];
  documents: readonly BotDocument[];
  savingDocument: boolean;
  updatingBot: boolean;
  updatingPolicy: boolean;
  deletingBot: boolean;
  onClose: () => void;
  onSelectTask: (taskId: string) => void;
  onOpenProofDiff?: (proof: BotDeliveryProof) => void;
  onOpenProofMedia?: (proof: BotDeliveryProof) => void;
  onOpenProofPreview?: (proof: BotDeliveryProof) => void;
  onSaveDocument: SaveBotDocumentFn;
  onTogglePause: () => void;
  onUpdateAutonomy: (level: BotAutonomyLevel) => void;
  onDelete: () => void;
  onOpenMigration?: ((direction: "to_cloud" | "to_local") => void) | undefined;
  cloudUsage?: CloudUsageSummary | undefined;
  offlineInfo?: { readonly computerName: string; readonly queuedCount: number } | undefined;
  settingsOpen?: boolean | undefined;
  onSettingsOpenChange?: ((open: boolean) => void) | undefined;
  triggersAndAutomationsSlot?: ReactNode | undefined;
  connectedServicesSlot?: ReactNode | undefined;
  /** Remote MCP server rows for the Advanced group of Bot settings. */
  remoteMcpServersSlot?: ReactNode | undefined;
  /** Open straight into Bot settings (for example from `Open model settings` on an `Error` card). */
  initialSettingsOpen?: boolean | undefined;
}) {
  const [tab, setTab] = useState<HomeTab>(() => (tasks.length > 0 ? "tasks" : "materials"));
  const [internalSettingsOpen, setInternalSettingsOpen] = useState(initialSettingsOpen);
  const settingsOpen = settingsOpenProp ?? internalSettingsOpen;
  function setSettingsOpen(next: boolean | ((open: boolean) => boolean)) {
    const resolved = typeof next === "function" ? next(settingsOpen) : next;
    if (onSettingsOpenChange) {
      onSettingsOpenChange(resolved);
    } else {
      setInternalSettingsOpen(resolved);
    }
  }
  const [editingKind, setEditingKind] = useState<BotDocumentKind | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const isQuotaExhausted =
    bot.status === "quota_exhausted" || Boolean(bot.runtime === "cloud" && cloudUsage?.exhausted);
  const isPaused = bot.status === "paused" || isQuotaExhausted;
  const envLabel = bot.runtime === "cloud" ? "cloud environment" : "this computer";
  const statusLine = isQuotaExhausted
    ? "Paused · cloud time used up today"
    : offlineInfo
      ? offlineInfo.queuedCount > 0
        ? `${offlineInfo.computerName} offline · ${offlineInfo.queuedCount} ${offlineInfo.queuedCount === 1 ? "event" : "events"} queued`
        : `${offlineInfo.computerName} offline`
      : isPaused
        ? "Paused"
        : bot.inProgressCount > 0
          ? `${bot.inProgressCount} ${bot.inProgressCount === 1 ? "task" : "tasks"} in progress · ${envLabel}`
          : bot.needsYouCount > 0
            ? `${bot.needsYouCount} waiting on you · ${envLabel}`
            : bot.runtime === "cloud"
              ? "Cloud environment"
              : "This computer";
  const showWarning80 =
    bot.runtime === "cloud" && Boolean(cloudUsage?.warning80) && !isQuotaExhausted;
  const remainingPct = cloudUsage ? remainingQuotaPercent(cloudUsage) : 0;

  const activeDocument = editingKind
    ? documents.find((doc) => doc.kind === editingKind)
    : undefined;

  function openEditor(doc: BotDocument) {
    setSettingsOpen(false);
    setEditingKind(doc.kind);
    setDraft(doc.content);
  }

  async function saveEditor() {
    if (!editingKind) return;
    await onSaveDocument(editingKind, draft);
    setEditingKind(null);
  }

  return (
    <aside
      id="bot-home"
      data-slot="bot-home-panel"
      aria-label={`${bot.name} home`}
      className="ring-hairline m-2 ml-0 flex w-85 flex-none flex-col overflow-hidden rounded-panel bg-surface-card shadow-rest ring-line-hair"
    >
      {settingsOpen ? (
        <div className="flex h-row-comfy flex-none items-center gap-0.5 px-2.5">
          <button
            type="button"
            aria-label="Back to home"
            onClick={() => setSettingsOpen(false)}
            className={cn(HEADER_BUTTON_CLASS, "text-fg-muted")}
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
          </button>
          <h2 className="m-0 flex-1 text-body font-semibold text-fg">Settings</h2>
          <button
            type="button"
            aria-label="Collapse home"
            onClick={onClose}
            className={cn(HEADER_BUTTON_CLASS, "text-fg-subtle")}
          >
            <X aria-hidden="true" className="size-3.5" />
          </button>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-end gap-1 px-2.5 pt-2.5">
            <button
              type="button"
              aria-label="Bot settings"
              aria-pressed={false}
              onClick={() => {
                setEditingKind(null);
                setSettingsOpen(true);
              }}
              className={cn(HEADER_BUTTON_CLASS, "text-fg-subtle")}
            >
              <Settings aria-hidden="true" className="size-4" />
            </button>
            <button
              type="button"
              aria-label="Collapse home"
              onClick={onClose}
              className={cn(HEADER_BUTTON_CLASS, "text-fg-subtle")}
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          </div>

          {/* Bot identity header */}
          <div className="flex flex-col items-center gap-1.5 px-5 pb-4">
            <BotAvatar
              seed={bot.avatar.seed}
              tone={bot.avatar.tone}
              size="lg"
              muted={isPaused || Boolean(offlineInfo)}
            />
            <h2 className="m-0 mt-0.5 text-title font-bold text-fg">{bot.name}</h2>
            <span data-slot="bot-home-status" className="text-body text-fg-muted">
              {statusLine}
            </span>
            {showWarning80 && (
              <span data-slot="bot-home-quota-notice" className="text-label text-fg-subtle">
                {remainingPct}% cloud time left today
              </span>
            )}

            {!editingKind && (
              <div
                role="tablist"
                aria-label="Home"
                className="mt-2 flex gap-0.5 rounded-capsule bg-fill-segment p-0.5"
              >
                {(
                  [
                    { id: "tasks", label: "Tasks" },
                    { id: "materials", label: "Materials" },
                  ] as const
                ).map((item) => {
                  const selected = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setTab(item.id)}
                      className={cn(
                        "h-7 cursor-pointer rounded-capsule border-0 px-4 text-body transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                        selected
                          ? "bg-fill-segment-on font-semibold text-fg"
                          : "bg-transparent font-normal text-fg-muted hover:text-fg",
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-4.5 overflow-auto px-4 pb-4">
        {settingsOpen ? (
          <BotSettingsView
            environmentId={environmentId}
            bot={bot}
            modelReadiness={modelReadiness}
            isPaused={isPaused}
            updatingBot={updatingBot}
            updatingPolicy={updatingPolicy}
            deletingBot={deletingBot}
            onTogglePause={onTogglePause}
            onUpdateAutonomy={onUpdateAutonomy}
            onRequestDelete={() => setConfirmDeleteOpen(true)}
            onOpenMigration={onOpenMigration}
            triggersAndAutomationsSlot={triggersAndAutomationsSlot}
            connectedServicesSlot={connectedServicesSlot}
            remoteMcpServersSlot={remoteMcpServersSlot}
          />
        ) : activeDocument ? (
          <section
            aria-label={`Edit ${activeDocument.fileName}`}
            className="flex min-h-0 flex-1 flex-col gap-3"
          >
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Back to Materials"
                onClick={() => setEditingKind(null)}
                className="grid size-7 cursor-pointer place-items-center rounded-capsule border-0 bg-fill-regular text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                <ArrowLeft aria-hidden="true" className="size-3.5" />
              </button>
              <h3 className="m-0 flex-1 font-mono text-body font-semibold text-fg">
                {activeDocument.fileName}
              </h3>
              <Button
                type="button"
                size="small"
                variant="primary"
                disabled={savingDocument || draft === activeDocument.content}
                onClick={() => void saveEditor()}
              >
                {savingDocument ? "Saving…" : "Save"}
              </Button>
            </div>
            <label className="flex min-h-0 flex-1 flex-col">
              <span className="sr-only">{activeDocument.fileName} contents</span>
              <textarea
                data-slot="bot-document-editor"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                className="min-h-64 flex-1 resize-none rounded-card border-0 bg-fill-regular p-3 font-mono text-label text-fg outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
              />
            </label>
          </section>
        ) : tab === "tasks" ? (
          <BotHomeTasksTab
            tasks={tasks}
            decisionCards={decisionCards}
            onSelectTask={onSelectTask}
          />
        ) : (
          <BotHomeMaterialsTab
            bot={bot}
            proofs={proofs}
            documents={documents}
            savingDocument={savingDocument}
            onOpenDocument={openEditor}
            onSaveDocument={onSaveDocument}
            onOpenProofDiff={onOpenProofDiff}
            onOpenProofMedia={onOpenProofMedia}
            onOpenProofPreview={onOpenProofPreview}
          />
        )}
      </div>

      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {bot.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes {bot.name}, its conversation history, SOUL.md, and MEMORY.md
              from this computer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deletingBot}
              onClick={() => {
                setConfirmDeleteOpen(false);
                onDelete();
              }}
            >
              Delete Bot
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}
