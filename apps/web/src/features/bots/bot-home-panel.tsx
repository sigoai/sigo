import {
  GUARANTEES_TITLE,
  type BotAutonomyLevel,
  type BotDecisionCardView,
  type BotDeliveryProof,
  type BotDocument,
  type BotModelReadiness,
  type BotSummary,
  type BotTask,
} from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import {
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  cn,
} from "../../ui/index.ts";
import { BotSkillsSection } from "../skills/bot-skills-section.tsx";
import { SkillDetailView } from "../skills/skill-detail-view.tsx";
import { SkillImportView } from "../skills/skill-import-form.tsx";
import { BotGuarantees } from "./bot-answering-settings.tsx";
import { BotDocumentView } from "./bot-document-view.tsx";
import { BOT_HOME_BAR_TITLE_CLASS, BotHomeCardBar, BotHomeCardBody } from "./bot-home-card.tsx";
import { BotHomeMaterialsTab } from "./bot-home-materials.tsx";
import { BotHomeTasksTab } from "./bot-home-tasks.tsx";
import type { BotHomeTab, BotHomeView } from "./bot-home-view.ts";
import type { SaveBotDocumentFn } from "./bot-materials-section.tsx";
import { RevealConversationContext } from "./bot-page-layout.tsx";
import { BotActionsMenu, BotSettingsView } from "./bot-settings-view.tsx";

const EMPTY_DECISION_CARDS: readonly BotDecisionCardView[] = [];
const EMPTY_PROOFS: readonly BotDeliveryProof[] = [];

const TABS: readonly { readonly id: BotHomeTab; readonly label: string }[] = [
  { id: "tasks", label: "Tasks" },
  { id: "materials", label: "Materials" },
  { id: "settings", label: "Settings" },
];

/** Several Bot pages can be mounted in a Desktop window, so the ids start with one of the page. */
const tabId = (page: string, tab: BotHomeTab) => `${page}-tab-${tab}`;
const panelId = (page: string) => `${page}-tabpanel`;

/** The three tabs in the title row; the arrow keys, Home and End move between them. */
function HomeTabs({
  pageId,
  botName,
  selected,
  onSelect,
}: {
  readonly pageId: string;
  readonly botName: string;
  readonly selected: BotHomeTab;
  readonly onSelect: (tab: BotHomeTab) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  function onKeyDown(event: KeyboardEvent) {
    const index = TABS.findIndex((tab) => tab.id === selected);
    const next = {
      ArrowLeft: (index + TABS.length - 1) % TABS.length,
      ArrowRight: (index + 1) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    }[event.key];
    const tab = next === undefined ? undefined : TABS[next];
    if (!tab) return;
    event.preventDefault();
    onSelect(tab.id);
    listRef.current?.querySelector<HTMLElement>(`[data-tab="${tab.id}"]`)?.focus();
  }
  return (
    <div ref={listRef} role="tablist" aria-label={botName} className="flex gap-0.5">
      {TABS.map(({ id, label }) => (
        <button
          key={id}
          id={tabId(pageId, id)}
          data-tab={id}
          type="button"
          role="tab"
          aria-selected={selected === id}
          aria-controls={panelId(pageId)}
          tabIndex={selected === id ? 0 : -1}
          onClick={() => onSelect(id)}
          onKeyDown={onKeyDown}
          className={cn(
            "h-7 cursor-pointer rounded-row border-0 px-2.5 text-body font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
            selected === id
              ? "bg-fill-selected text-fg"
              : "bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** A page that opens takes the keyboard from the row that it replaced, and gives it back to its tab. */
function useViewFocus(view: BotHomeView) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef(view);
  useLayoutEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    ref.current
      ?.querySelector<HTMLElement>(
        '[data-slot="bot-home-card-bar"] button, [role="tab"][aria-selected="true"]',
      )
      ?.focus();
  }, [view]);
  return ref;
}

/**
 * Bot home (DeskBotMaterials board, decision 0203): Tasks, Materials and Settings, named in the title
 * row. Rules, Memory, a skill and Add a skill open over Materials, with a way back to it. The page
 * around it owns the card, its width and whether it is open.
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
  view,
  onViewChange,
  onWrite,
  triggersAndAutomationsSlot,
  connectedServicesSlot,
  remoteMcpServersSlot,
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
  view: BotHomeView;
  onViewChange: (view: BotHomeView) => void;
  /** Gives the keyboard to the message field. */
  onWrite: () => void;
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
  triggersAndAutomationsSlot?: ReactNode | undefined;
  connectedServicesSlot?: ReactNode | undefined;
  remoteMcpServersSlot?: ReactNode | undefined;
}) {
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const revealConversation = use(RevealConversationContext);
  const ref = useViewFocus(view);
  const pageId = useId();

  const isPaused =
    bot.status === "paused" ||
    bot.status === "quota_exhausted" ||
    Boolean(bot.runtime === "cloud" && cloudUsage?.exhausted);
  const page = view.tab === "materials" ? view.page : undefined;
  const openedDocument =
    page?.kind === "document" ? documents.find((doc) => doc.kind === page.doc) : undefined;
  const backToMaterials = () => onViewChange({ tab: "materials" });
  const openSkill = (slug: string) =>
    onViewChange({ tab: "materials", page: { kind: "skill", slug } });

  let content: ReactNode;
  if (openedDocument) {
    content = (
      <BotDocumentView
        key={openedDocument.kind}
        bot={{ environmentId, botId: bot.id }}
        botName={bot.name}
        doc={openedDocument}
        saving={savingDocument}
        onSaveDocument={onSaveDocument}
        onBack={backToMaterials}
      />
    );
  } else if (page?.kind === "skill") {
    content = (
      <SkillDetailView
        key={page.slug}
        environmentId={bot.environmentId}
        botId={bot.id}
        botName={bot.name}
        slug={page.slug}
        onBack={backToMaterials}
        onOpenSkill={openSkill}
      />
    );
  } else if (page?.kind === "importSkill") {
    content = (
      <SkillImportView
        environmentId={bot.environmentId}
        botId={bot.id}
        onBack={backToMaterials}
        onImported={openSkill}
      />
    );
  } else if (view.tab === "settings" && view.page === "guarantees") {
    content = (
      <>
        <BotHomeCardBar to="Settings" onBack={() => onViewChange({ tab: "settings" })}>
          <h2 className={BOT_HOME_BAR_TITLE_CLASS}>{GUARANTEES_TITLE}</h2>
        </BotHomeCardBar>
        <BotHomeCardBody className="pl-0">
          <BotGuarantees botName={bot.name} />
        </BotHomeCardBody>
      </>
    );
  } else {
    content = (
      <>
        <div data-slot="bot-home-header" className="bot-home-bar">
          <HomeTabs
            pageId={pageId}
            botName={bot.name}
            selected={view.tab}
            onSelect={(tab) => onViewChange({ tab })}
          />
          <span className="flex-1" />
          <BotActionsMenu
            botName={bot.name}
            isPaused={isPaused}
            updatingBot={updatingBot}
            deletingBot={deletingBot}
            onTogglePause={onTogglePause}
            onRequestDelete={() => setConfirmDeleteOpen(true)}
          />
        </div>
        <div
          key={view.tab}
          id={panelId(pageId)}
          role="tabpanel"
          aria-labelledby={tabId(pageId, view.tab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <BotHomeCardBody>
            {view.tab === "tasks" && (
              <BotHomeTasksTab
                botName={bot.name}
                tasks={tasks}
                decisionCards={decisionCards}
                onSelectTask={(taskId) => {
                  revealConversation();
                  onSelectTask(taskId);
                }}
                onWrite={() => {
                  revealConversation();
                  onWrite();
                }}
              />
            )}
            {view.tab === "materials" && (
              <BotHomeMaterialsTab
                environmentId={environmentId}
                bot={bot}
                proofs={proofs}
                documents={documents}
                savingDocument={savingDocument}
                skillsSection={
                  <BotSkillsSection
                    environmentId={bot.environmentId}
                    botId={bot.id}
                    botName={bot.name}
                    onOpenSkill={openSkill}
                    onImportSkill={() =>
                      onViewChange({ tab: "materials", page: { kind: "importSkill" } })
                    }
                  />
                }
                onOpenDocument={(doc) =>
                  onViewChange({ tab: "materials", page: { kind: "document", doc } })
                }
                onSaveDocument={onSaveDocument}
                onOpenProofDiff={onOpenProofDiff}
                onOpenProofMedia={onOpenProofMedia}
                onOpenProofPreview={onOpenProofPreview}
              />
            )}
            {view.tab === "settings" && (
              <BotSettingsView
                environmentId={environmentId}
                bot={bot}
                modelReadiness={modelReadiness}
                updatingPolicy={updatingPolicy}
                onUpdateAutonomy={onUpdateAutonomy}
                onOpenGuarantees={() => onViewChange({ tab: "settings", page: "guarantees" })}
                onOpenMigration={onOpenMigration}
                onStartFresh={onStartFresh}
                cloudUsage={cloudUsage}
                triggersAndAutomationsSlot={triggersAndAutomationsSlot}
                connectedServicesSlot={connectedServicesSlot}
                remoteMcpServersSlot={remoteMcpServersSlot}
              />
            )}
          </BotHomeCardBody>
        </div>
      </>
    );
  }

  return (
    <div ref={ref} data-slot="bot-home-panel" className="flex min-h-0 flex-1 flex-col">
      {content}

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
    </div>
  );
}
