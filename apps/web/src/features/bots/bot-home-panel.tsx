import {
  formatBotRelativeTime,
  formatDeliveryMaterialsSummary,
  formatTaskWaitingTag,
  groupBotTasksForHome,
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
import { botComputerName } from "@sigo/model-access/headless";
import {
  ArrowLeft,
  ArrowRightLeft,
  CheckCircle2,
  ChevronRight,
  Circle,
  Cloud,
  FileText,
  GitPullRequest,
  Image,
  Laptop,
  Lock,
  Pause,
  Play,
  Settings,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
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
  StatusDot,
} from "../../ui/index.ts";
import { BotSkillsSection } from "../skills/bot-skills-section.tsx";
import { useNow } from "../workbench/use-now.ts";
import { BotModelSettingsSection } from "./bot-model-settings.tsx";

type HomeTab = "tasks" | "materials";

const EMPTY_DECISION_CARDS: readonly BotDecisionCardView[] = [];
const EMPTY_PROOFS: readonly BotDeliveryProof[] = [];

const AUTONOMY_OPTIONS: readonly {
  readonly id: BotAutonomyLevel;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    id: "ask_everything",
    label: "Ask everything",
    description: "Pause and ask you for every question.",
  },
  {
    id: "routine_questions",
    label: "Routine questions",
    description: "Answer routine engineering prompts automatically; ask on product choices.",
  },
  {
    id: "all_except_guardrails",
    label: "All except guardrails",
    description: "Answer all non-guardrail prompts automatically.",
  },
];

function TaskRow({
  task,
  pendingKind,
  first,
  onSelect,
}: {
  task: BotTask;
  pendingKind?: BotDecisionCardView["kind"] | undefined;
  first: boolean;
  onSelect: (taskId: string) => void;
}) {
  const tag =
    task.status === "waiting"
      ? formatTaskWaitingTag(task.waitingReason)
      : task.status === "needs_you"
        ? pendingKind === "delivery"
          ? "To review"
          : pendingKind === "guardrail"
            ? "Guardrail"
            : pendingKind === "error"
              ? "Failed"
              : pendingKind === "question"
                ? "Question"
                : "Needs you"
        : undefined;

  return (
    <button
      type="button"
      data-slot="bot-home-task-row"
      data-task-id={task.id}
      data-task-status={task.status}
      onClick={() => onSelect(task.id)}
      className={cn(
        "flex h-10 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
        !first && "border-t border-line-hair",
      )}
    >
      <span className="grid size-3.5 flex-none place-items-center">
        {task.status === "needs_you" ? (
          <StatusDot status="attention" variant="dot" />
        ) : task.status === "in_progress" || task.status === "waiting" ? (
          <StatusDot status="active" variant="dot" />
        ) : task.status === "done" ? (
          <CheckCircle2 aria-hidden="true" className="size-3.5 text-status-done" />
        ) : (
          <Circle aria-hidden="true" className="size-3 text-fg-subtle" />
        )}
      </span>
      <span className="flex-none font-mono text-caption text-fg-subtle">#{task.number}</span>
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
      {tag && <span className="flex-none text-label text-fg-subtle">{tag}</span>}
    </button>
  );
}

/**
 * Collapsible right-hand Bot home panel (DeskBotChat board, Decision 0051).
 * Hosts the grouped Tasks tab (`Needs you`, `In progress`, `Planned`, folded `Done N`),
 * Materials tab (viewing and editing SOUL.md & MEMORY.md), and Bot settings
 * (autonomy level, non-delegable guardrails, pause/resume, delete confirmation).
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
  triggersAndAutomationsSlot,
  connectedServicesSlot,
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
  onSaveDocument: (kind: BotDocumentKind, content: string) => Promise<void>;
  onTogglePause: () => void;
  onUpdateAutonomy: (level: BotAutonomyLevel) => void;
  onDelete: () => void;
  onOpenMigration?: ((direction: "to_cloud" | "to_local") => void) | undefined;
  cloudUsage?: CloudUsageSummary | undefined;
  offlineInfo?: { readonly computerName: string; readonly queuedCount: number } | undefined;
  triggersAndAutomationsSlot?: ReactNode | undefined;
  connectedServicesSlot?: ReactNode | undefined;
  /** Open straight into Bot settings (for example from `Open model settings` on an `Error` card). */
  initialSettingsOpen?: boolean | undefined;
}) {
  const [tab, setTab] = useState<HomeTab>(() => (tasks.length > 0 ? "tasks" : "materials"));
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(initialSettingsOpen);
  const [editingKind, setEditingKind] = useState<BotDocumentKind | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const now = useNow();

  const isQuotaExhausted =
    bot.status === "quota_exhausted" || Boolean(bot.runtime === "cloud" && cloudUsage?.exhausted);
  const isPaused = bot.status === "paused" || isQuotaExhausted;
  const envLabel = bot.runtime === "cloud" ? "cloud environment" : "this computer";
  const statusLine = isQuotaExhausted
    ? "Paused · cloud time used up"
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

  const groups = groupBotTasksForHome(tasks);
  const pendingKindByTaskId = new Map<string, BotDecisionCardView["kind"]>();
  for (const card of decisionCards) {
    if (card.status === "pending" && card.taskId && !pendingKindByTaskId.has(card.taskId)) {
      pendingKindByTaskId.set(card.taskId, card.kind);
    }
  }
  const taskSections = [
    { id: "needs_you", label: "Needs you", items: groups.needsYou },
    { id: "in_progress", label: "In progress", items: groups.inProgress },
    { id: "planned", label: "Planned", items: groups.planned },
  ].filter((section) => section.items.length > 0);

  const deliveryMaterials = proofs.flatMap((proof) => {
    const ago = formatBotRelativeTime(proof.createdAt, now);
    const items: Array<{
      readonly id: string;
      readonly kind: "pr" | "preview" | "media";
      readonly title: string;
      readonly meta: string;
      readonly proof: BotDeliveryProof;
    }> = [];
    items.push({
      id: `${proof.id}:pr`,
      kind: "pr",
      title: proof.prLabel ? `${proof.prLabel} ${proof.title}` : proof.title,
      meta: `#${proof.taskNumber} · ${ago}`,
      proof,
    });
    if (proof.preview.state !== "unavailable") {
      items.push({
        id: `${proof.id}:preview`,
        kind: "preview",
        title: proof.preview.title ?? `Live preview #${proof.taskNumber}`,
        meta: `#${proof.taskNumber} · ${proof.preview.environmentKind === "cloud" ? "cloud environment" : "local environment"}`,
        proof,
      });
    }
    if (proof.media.length > 0) {
      items.push({
        id: `${proof.id}:media`,
        kind: "media",
        title: formatDeliveryMaterialsSummary(proof),
        meta: `#${proof.taskNumber} · ${ago}`,
        proof,
      });
    }
    return items;
  });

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

  function docMeta(doc: BotDocument): string {
    const ago = formatBotRelativeTime(doc.updatedAt, now);
    if (doc.kind === "soul") {
      return `Role and rules · ${doc.updatedBy === "user" ? "you edited" : `${bot.name} updated`} ${ago}`;
    }
    const notesLabel =
      bot.memoryNoteCount === 1 ? "1 note saved" : `${bot.memoryNoteCount} notes saved`;
    return `Memory · ${notesLabel} · ${ago}`;
  }

  return (
    <aside
      id="bot-home"
      data-slot="bot-home-panel"
      aria-label={`${bot.name} home`}
      className="m-2 ml-0 flex w-85 flex-none flex-col overflow-hidden rounded-panel bg-surface-card ring-1 ring-line-hair"
    >
      <div className="flex items-center justify-end gap-1 px-2.5 pt-2.5">
        <button
          type="button"
          aria-label="Bot settings"
          aria-pressed={settingsOpen}
          onClick={() => {
            setEditingKind(null);
            setSettingsOpen((open) => !open);
          }}
          className={cn(
            "grid size-7 cursor-pointer place-items-center rounded-capsule border-0 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
            settingsOpen
              ? "bg-fill-strong text-fg"
              : "bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg",
          )}
        >
          <Settings aria-hidden="true" className="size-4" />
        </button>
        <button
          type="button"
          aria-label="Collapse home"
          onClick={onClose}
          className="grid size-7 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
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
            {remainingPct}% cloud time left this month
          </span>
        )}

        {!settingsOpen && !editingKind && (
          <div
            role="tablist"
            aria-label="Home"
            className="mt-2 flex gap-0.5 rounded-capsule bg-fill-regular p-0.5"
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

      <div className="flex min-h-0 flex-1 flex-col gap-4.5 overflow-auto px-4 pb-4">
        {settingsOpen ? (
          <div className="flex flex-col gap-4">
            <BotModelSettingsSection
              environmentId={environmentId}
              botId={bot.id}
              computerLabel={botComputerName(bot.runtime)}
              modelReadiness={modelReadiness}
            />

            {triggersAndAutomationsSlot}
            {connectedServicesSlot}

            <section aria-label="Autonomy level" className="flex flex-col gap-1.5">
              <h3 className="m-0 px-1 text-body font-bold text-fg">Delegated-answer level</h3>
              <div
                role="radiogroup"
                aria-label="Delegated-answer level"
                className="overflow-hidden rounded-card bg-fill-regular"
              >
                {AUTONOMY_OPTIONS.map((opt, index) => {
                  const active = bot.autonomyLevel === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={updatingPolicy}
                      data-slot="bot-autonomy-option"
                      data-autonomy={opt.id}
                      onClick={() => onUpdateAutonomy(opt.id)}
                      className={cn(
                        "flex w-full cursor-pointer flex-col gap-0.5 border-0 bg-transparent px-3 py-2.5 text-left transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50",
                        index > 0 && "border-t border-line-hair",
                        active && "bg-fill-selected",
                      )}
                    >
                      <span className="text-body font-medium text-fg">{opt.label}</span>
                      <span className="text-caption text-fg-subtle">{opt.description}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section aria-label="Guardrails" className="flex flex-col gap-1.5">
              <h3 className="m-0 px-1 text-body font-bold text-fg">
                Guardrails{" "}
                <span className="font-normal text-fg-subtle">
                  {bot.guardrails.filter((g) => g.enabled).length} active
                </span>
              </h3>
              <div className="overflow-hidden rounded-card bg-fill-regular">
                {bot.guardrails.map((rule, index) => (
                  <div
                    key={rule.id}
                    data-slot="bot-guardrail-row"
                    data-rule-id={rule.id}
                    className={cn(
                      "flex items-start gap-2.5 px-3 py-2.5",
                      index > 0 && "border-t border-line-hair",
                    )}
                  >
                    <ShieldAlert
                      aria-hidden="true"
                      className="mt-0.5 size-3.5 flex-none text-status-attention"
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-body font-medium text-fg">{rule.label}</span>
                      <span className="text-caption text-fg-subtle">
                        Always requires your approval
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {onOpenMigration && (
              <section
                aria-label="Runtime environment"
                data-slot="bot-runtime-settings"
                className="flex flex-col gap-1.5"
              >
                <h3 className="m-0 px-1 text-body font-bold text-fg">Runtime environment</h3>
                <div className="overflow-hidden rounded-card bg-fill-regular">
                  <div className="flex min-h-11 items-center gap-2.5 px-3 py-2 text-body text-fg">
                    {bot.runtime === "cloud" ? (
                      <Cloud aria-hidden="true" className="size-4 flex-none text-fg-muted" />
                    ) : (
                      <Laptop aria-hidden="true" className="size-4 flex-none text-fg-muted" />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {bot.runtime === "cloud" ? "Cloud environment" : "This computer"}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-slot="bot-settings-migrate-button"
                    onClick={() =>
                      onOpenMigration(bot.runtime === "cloud" ? "to_local" : "to_cloud")
                    }
                    className="flex h-11 w-full cursor-pointer items-center gap-2.5 border-0 border-t border-line-hair bg-transparent px-3 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
                  >
                    <ArrowRightLeft aria-hidden="true" className="size-4 flex-none text-fg-muted" />
                    <span className="flex-1">
                      {bot.runtime === "cloud" ? "Move back to local" : "Move to cloud environment"}
                    </span>
                  </button>
                </div>
              </section>
            )}

            <section aria-label="Bot settings" className="flex flex-col gap-1.5">
              <h3 className="m-0 px-1 text-body font-bold text-fg">Bot settings</h3>
              <div className="overflow-hidden rounded-card bg-fill-regular">
                <button
                  type="button"
                  disabled={updatingBot}
                  data-slot="bot-pause-button"
                  onClick={onTogglePause}
                  className="flex h-11 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50"
                >
                  {isPaused ? (
                    <Play aria-hidden="true" className="size-4 flex-none text-fg-muted" />
                  ) : (
                    <Pause aria-hidden="true" className="size-4 flex-none text-fg-muted" />
                  )}
                  <span className="flex-1">{isPaused ? "Resume Bot" : "Pause Bot"}</span>
                </button>
                <button
                  type="button"
                  disabled={deletingBot}
                  data-slot="bot-delete-button"
                  onClick={() => setConfirmDeleteOpen(true)}
                  className="flex h-11 w-full cursor-pointer items-center gap-2.5 border-0 border-t border-line-hair bg-transparent px-3 text-left text-body text-danger transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-50"
                >
                  <Trash2 aria-hidden="true" className="size-4 flex-none" />
                  <span className="flex-1">Delete Bot</span>
                </button>
              </div>
            </section>
          </div>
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
          <div className="flex flex-col gap-4.5">
            {taskSections.length === 0 && groups.done.length === 0 && (
              <section aria-label="Tasks" className="flex flex-col gap-2">
                <h3 className="m-0 px-1 text-body font-bold text-fg">Tasks</h3>
                <div className="rounded-card bg-fill-regular px-3.5 py-4 text-body text-fg-subtle">
                  No tasks yet. Send a message in the conversation to assign work.
                </div>
              </section>
            )}
            {taskSections.map((section) => (
              <section
                key={section.id}
                aria-label={section.label}
                className="flex flex-col gap-1.5"
              >
                <h3 className="m-0 px-1 text-body font-bold text-fg">
                  {section.label}{" "}
                  <span className="font-normal text-fg-subtle">{section.items.length}</span>
                </h3>
                <div className="overflow-hidden rounded-card bg-fill-regular">
                  {section.items.map((task, idx) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      pendingKind={pendingKindByTaskId.get(task.id)}
                      first={idx === 0}
                      onSelect={onSelectTask}
                    />
                  ))}
                </div>
              </section>
            ))}
            {groups.done.length > 0 && (
              <div className="overflow-hidden rounded-card bg-fill-regular">
                <button
                  type="button"
                  aria-expanded={doneExpanded}
                  data-slot="bot-home-done-toggle"
                  onClick={() => setDoneExpanded((open) => !open)}
                  className="flex h-10 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-body text-fg-muted transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
                >
                  <CheckCircle2
                    aria-hidden="true"
                    className="size-3.5 flex-none text-status-done"
                  />
                  <span className="flex-1">Done {groups.done.length}</span>
                  <ChevronRight
                    aria-hidden="true"
                    className={cn("size-3 transition-transform", doneExpanded && "rotate-90")}
                  />
                </button>
                {doneExpanded &&
                  groups.done.map((task) => (
                    <TaskRow key={task.id} task={task} first={false} onSelect={onSelectTask} />
                  ))}
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4.5">
            {deliveryMaterials.length > 0 && (
              <section
                aria-label="Delivery evidence"
                data-slot="bot-materials-delivery"
                className="flex flex-col gap-1.5"
              >
                <h3 className="m-0 px-1 text-body font-bold text-fg">Delivery evidence</h3>
                <div className="overflow-hidden rounded-card bg-fill-regular">
                  {deliveryMaterials.map((item, index) => (
                    <button
                      key={item.id}
                      type="button"
                      data-slot="bot-delivery-material-row"
                      data-material-kind={item.kind}
                      data-proof-id={item.proof.id}
                      onClick={() => {
                        if (item.kind === "preview") onOpenProofPreview?.(item.proof);
                        else if (item.kind === "media") onOpenProofMedia?.(item.proof);
                        else onOpenProofDiff?.(item.proof);
                      }}
                      className={cn(
                        "flex h-12 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
                        index > 0 && "border-t border-line-hair",
                      )}
                    >
                      <span className="grid size-7 flex-none place-items-center rounded-tile bg-surface-card text-fg-muted">
                        {item.kind === "preview" ? (
                          <Lock aria-hidden="true" className="size-3.5" />
                        ) : item.kind === "media" ? (
                          <Image aria-hidden="true" className="size-3.5" />
                        ) : (
                          <GitPullRequest aria-hidden="true" className="size-3.5" />
                        )}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-body text-fg">{item.title}</span>
                        <span className="truncate text-caption text-fg-subtle">{item.meta}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section aria-label="Rules and memory" className="flex flex-col gap-1.5">
              <h3 className="m-0 px-1 text-body font-bold text-fg">Rules and memory</h3>
              <div className="overflow-hidden rounded-card bg-fill-regular">
                {documents.map((doc, index) => (
                  <button
                    key={doc.kind}
                    type="button"
                    data-slot="bot-material-row"
                    data-doc-kind={doc.kind}
                    onClick={() => openEditor(doc)}
                    className={cn(
                      "flex h-12 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 text-left text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
                      index > 0 && "border-t border-line-hair",
                    )}
                  >
                    <span className="grid size-7 flex-none place-items-center rounded-tile bg-surface-card text-fg-muted">
                      <FileText aria-hidden="true" className="size-3.5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-mono text-label font-medium text-fg">
                        {doc.fileName}
                      </span>
                      <span className="truncate text-caption text-fg-subtle">{docMeta(doc)}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
            <BotSkillsSection environmentId={bot.environmentId} botId={bot.id} />
          </div>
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
