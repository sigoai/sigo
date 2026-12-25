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
import { Settings } from "lucide-react";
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
  cn,
} from "../../ui/index.ts";
import { BotSkillsSection } from "../skills/bot-skills-section.tsx";
import { SkillDetailView } from "../skills/skill-detail-view.tsx";
import { SkillImportView } from "../skills/skill-import-form.tsx";
import { BotDocumentView } from "./bot-document-view.tsx";
import { BotHomeCardBar, BotHomeCardBody } from "./bot-home-card.tsx";
import { BotHomeMaterialsTab } from "./bot-home-materials.tsx";
import { BotHomeTasksTab } from "./bot-home-tasks.tsx";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { BotActionsMenu, BotSettingsView } from "./bot-settings-view.tsx";

type HomeTab = "tasks" | "materials";

/** A sub-view of the card opened from Materials (decision 0142). */
type HomeSubView =
  | { readonly kind: "document"; readonly doc: BotDocumentKind }
  | { readonly kind: "skill"; readonly slug: string }
  | { readonly kind: "importSkill" };

/** Bot home's own card, drawn like the Bot conversation card (`BOT_SESSION_CARD`); placement lives in styles.css. */
export const BOT_HOME_CARD_CLASS =
  "bot-home-card ring-hairline rounded-panel bg-surface-card shadow-rest ring-line-hair";

const EMPTY_DECISION_CARDS: readonly BotDecisionCardView[] = [];
const EMPTY_PROOFS: readonly BotDeliveryProof[] = [];

/**
 * Right-rail Bot home panel (DeskBotChat and DeskBotMaterials boards, ADR-0071, decisions 0051,
 * 0133, 0134, 0137 & 0142): an empty 44px title-bar row over its own card. Home holds the settings
 * gear in the card's top-right corner, the centred identity with `Tasks | Materials`, and one
 * thin-scroll body: grouped Tasks (`Needs you`, `In progress`, `Planned`, folded `Done N`) or
 * Materials. Settings, Rules / Memory, a skill and Import skill open as sub-views with a card bar.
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
  open = true,
  onSelectTask,
  onOpenProofDiff,
  onOpenProofMedia,
  onOpenProofPreview,
  onSaveDocument,
  onTogglePause,
  onUpdateAutonomy,
  onDelete,
  onOpenMigration,
  onStartFresh,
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
  /** Whether the hosting DeskShell right rail is currently open; sets `aria-hidden` while hibernated. */
  open?: boolean | undefined;
  onSelectTask: (taskId: string) => void;
  onOpenProofDiff?: (proof: BotDeliveryProof) => void;
  onOpenProofMedia?: (proof: BotDeliveryProof) => void;
  onOpenProofPreview?: (proof: BotDeliveryProof) => void;
  onSaveDocument: SaveBotDocumentFn;
  onTogglePause: () => void;
  onUpdateAutonomy: (level: BotAutonomyLevel) => void;
  onDelete: () => void;
  onOpenMigration?: ((direction: "to_cloud" | "to_local") => void) | undefined;
  onStartFresh?: (() => void) | undefined;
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
  const [subView, setSubView] = useState<HomeSubView | null>(null);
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

  const activeDocument =
    subView?.kind === "document" ? documents.find((doc) => doc.kind === subView.doc) : undefined;
  const closeSubView = () => setSubView(null);

  function openEditor(doc: BotDocument) {
    setSettingsOpen(false);
    setSubView({ kind: "document", doc: doc.kind });
    setDraft(doc.content);
  }

  async function saveEditor(kind: BotDocumentKind) {
    await onSaveDocument(kind, draft);
    setSubView(null);
  }

  return (
    <aside
      data-slot="bot-home-panel"
      aria-label={`${bot.name} home`}
      aria-hidden={!open || undefined}
      className="workbench-right-rail-surface bot-home-surface"
    >
      {/* The title-bar row stays empty: it drags the window and clears the pinned rail toggle. */}
      <div data-slot="bot-home-header" aria-hidden="true" className="bot-home-rail-header" />

      <div data-slot="bot-home-card" className={BOT_HOME_CARD_CLASS}>
        {settingsOpen ? (
          <>
            <BotHomeCardBar
              backLabel="Back to Home"
              onBack={() => {
                setSubView(null);
                setSettingsOpen(false);
              }}
            >
              <h2 className="right-rail-title flex-1">Settings</h2>
              <BotActionsMenu
                botName={bot.name}
                isPaused={isPaused}
                updatingBot={updatingBot}
                deletingBot={deletingBot}
                onTogglePause={onTogglePause}
                onRequestDelete={() => setConfirmDeleteOpen(true)}
              />
            </BotHomeCardBar>
            <BotHomeCardBody>
              <BotSettingsView
                environmentId={environmentId}
                bot={bot}
                modelReadiness={modelReadiness}
                updatingPolicy={updatingPolicy}
                onUpdateAutonomy={onUpdateAutonomy}
                onOpenMigration={onOpenMigration}
                onStartFresh={onStartFresh}
                triggersAndAutomationsSlot={triggersAndAutomationsSlot}
                connectedServicesSlot={connectedServicesSlot}
                remoteMcpServersSlot={remoteMcpServersSlot}
              />
            </BotHomeCardBody>
          </>
        ) : activeDocument ? (
          <BotDocumentView
            doc={activeDocument}
            botName={bot.name}
            draft={draft}
            saving={savingDocument}
            onDraftChange={setDraft}
            onSave={() => void saveEditor(activeDocument.kind)}
            onBack={closeSubView}
          />
        ) : subView?.kind === "skill" ? (
          <SkillDetailView
            key={subView.slug}
            environmentId={bot.environmentId}
            botId={bot.id}
            botName={bot.name}
            slug={subView.slug}
            onBack={closeSubView}
            onOpenSkill={(slug) => setSubView({ kind: "skill", slug })}
          />
        ) : subView?.kind === "importSkill" ? (
          <SkillImportView
            environmentId={bot.environmentId}
            botId={bot.id}
            botName={bot.name}
            onBack={closeSubView}
            onImported={(slug) => setSubView({ kind: "skill", slug })}
          />
        ) : (
          <>
            <button
              type="button"
              aria-label="Bot settings"
              title="Bot settings"
              onClick={() => {
                setSubView(null);
                setSettingsOpen(true);
              }}
              className="right-rail-icon-btn bot-home-settings-btn"
            >
              <Settings aria-hidden="true" className="size-4" />
            </button>

            {/* Bot identity header: shown only on default Home view (Tasks / Materials) per Decision 0133 */}
            <div
              data-slot="bot-home-identity"
              className="flex flex-none flex-col items-center gap-1.5 px-3 pt-5 pb-4"
            >
              <BotAvatar
                seed={bot.avatar.seed}
                tone={bot.avatar.tone}
                size="lg"
                muted={isPaused || Boolean(offlineInfo)}
              />
              <p className="m-0 mt-0.5 text-title font-bold text-fg">{bot.name}</p>
              <span data-slot="bot-home-status" className="text-body text-fg-muted">
                {statusLine}
              </span>
              {showWarning80 && (
                <span data-slot="bot-home-quota-notice" className="text-label text-fg-subtle">
                  {remainingPct}% cloud time left today
                </span>
              )}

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
            </div>

            <BotHomeCardBody>
              {tab === "tasks" ? (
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
                  skillsSection={
                    <BotSkillsSection
                      environmentId={bot.environmentId}
                      botId={bot.id}
                      botName={bot.name}
                      onOpenSkill={(slug) => setSubView({ kind: "skill", slug })}
                      onImportSkill={() => setSubView({ kind: "importSkill" })}
                    />
                  }
                  onOpenDocument={openEditor}
                  onSaveDocument={onSaveDocument}
                  onOpenProofDiff={onOpenProofDiff}
                  onOpenProofMedia={onOpenProofMedia}
                  onOpenProofPreview={onOpenProofPreview}
                />
              )}
            </BotHomeCardBody>
          </>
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
