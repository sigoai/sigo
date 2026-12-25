import {
  approvalCause,
  formatDecisionResolvedLine,
  isTurnErrorCard,
  reviewApproval,
  type BotDecisionAnswer,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import { Ban, CheckCircle2, Smartphone, Terminal } from "lucide-react";
import {
  useState,
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type SetStateAction,
} from "react";

import { DecisionActions } from "./bot-decision-card-actions.tsx";
import { DecisionBody } from "./bot-decision-card-body.tsx";
import {
  BTN_BASE,
  KindIcon,
  kindMetaOf,
  visualStateOf,
  type InlineComposeMode,
} from "./bot-decision-card-shared.tsx";
import { cn } from "./lib/utils.ts";

export interface BotDecisionCardProps {
  readonly card: BotDecisionCardView;
  /** Current device label used to distinguish local settlement vs `"Approved on <Device>"`. */
  readonly currentDeviceLabel?: string | undefined;
  /** Relative time label for open/settled timestamps (e.g., `"waiting 1 min"`, `"2 min ago"`). */
  readonly timeLabel?: string | undefined;
  /** Disable actions while a CAS mutation is in flight. */
  readonly pending?: boolean | undefined;
  /** Answer a pending card via optimistic CAS. */
  readonly onAnswer?: ((answer: BotDecisionAnswer) => void) | undefined;
  /** Open the underlying coding terminal (`"Open terminal"`). */
  readonly onOpenTerminal?: (() => void) | undefined;
  /** Send a quoted reply routed to the task's active coding terminal. */
  readonly onReply?: ((text: string) => void) | undefined;
  /** Optional external reply button handler (for example, focusing the chat composer with quote context). */
  readonly onStartReply?: (() => void) | undefined;
  /** Optional Live preview click handler (Ready state). */
  readonly onOpenPreview?: (() => void) | undefined;
  /** Optional Live preview wake handler (Hibernated / asleep state `"Wake and preview"`). */
  readonly onWakePreview?: (() => void) | undefined;
  /** Disables the Live preview button while opening or waking. */
  readonly previewBusy?: boolean | undefined;
  /** Clickable change list handler opening Sigo's read-only diff view (optional filePath). */
  readonly onOpenFileDiff?: ((filePath?: string) => void) | undefined;
  /** Clickable QA screenshot or recording thumbnail handler. */
  readonly onOpenMedia?: ((mediaId: string) => void) | undefined;
  /** Optional rich interactive body for `setting` cards (Connect services, Automations, Repo binding). */
  readonly settingContent?: ReactNode | undefined;
  /** Bot name used in turn `Error` card copy (decision 0122). */
  readonly botName?: string | undefined;
  /** Open Bot settings at the Bot model section (`Open model settings` on a model `Error` card). */
  readonly onOpenModelSettings?: (() => void) | undefined;
  /** Open Bot settings, where a fresh start ends approvals caused by text from outside (decision 0198). */
  readonly onOpenBotSettings?: (() => void) | undefined;
  readonly className?: string | undefined;
}

/**
 * Shared Bot DecisionCard component matching `docs/design/BotDecisionCard.dc.html` (Decisions 0024, 0050, 0055, 0056).
 * Supports all 5 variants (`question`, `guardrail`, `delivery`, `error`, `setting`) and 4 states
 * (`open`, `resolved`, `resolvedElsewhere`, `stale` / `Expired`). Guardrail approval requires
 * explicit click or `Cmd+Enter` (`Ctrl+Enter` on non-Mac) and never approves on bare `Enter`.
 */
export function BotDecisionCard({
  card,
  currentDeviceLabel,
  timeLabel,
  pending = false,
  onAnswer,
  onOpenTerminal,
  onReply,
  onStartReply,
  onOpenPreview,
  onWakePreview,
  previewBusy = false,
  onOpenFileDiff,
  onOpenMedia,
  settingContent,
  botName,
  onOpenModelSettings,
  onOpenBotSettings,
  className,
}: BotDecisionCardProps) {
  const [composeMode, setComposeMode] = useState<InlineComposeMode>(null);
  const [draft, setDraft] = useState("");
  const [openedText, setOpenedText] = useState<string | null>(null);

  // A new version of the card can hold other text, so it has to be opened again.
  const textKey = `${card.id}:${card.version}`;
  const review =
    card.kind === "guardrail" ? reviewApproval(card.payload, openedText === textKey) : undefined;
  const cause =
    card.kind === "guardrail" ? approvalCause(card.payload, botName ?? "The Bot") : undefined;
  const resolvedInfo = formatDecisionResolvedLine(card, currentDeviceLabel);
  const visualState = visualStateOf(card, resolvedInfo.elsewhere);
  const isStale = visualState === "stale";
  const isLine = visualState === "resolved" || visualState === "resolvedElsewhere";
  const disabled = isStale || pending;
  const taskLabel = card.taskNumber !== undefined ? `#${card.taskNumber}` : "";
  const { label: kindLabel, toneClass } = kindMetaOf(card, isStale);

  if (isLine) {
    return (
      <section
        data-slot="bot-decision-card"
        data-card-id={card.id}
        data-task-id={card.taskId}
        data-kind={card.kind}
        data-state={visualState}
        aria-label={`${kindLabel}${taskLabel ? ` ${taskLabel}` : ""} ${card.payload.title}`}
        className={cn(
          "box-border flex w-full max-w-160 items-center gap-2 rounded-card px-3 py-2 text-body-sm text-fg-muted ring-1 ring-line-hair",
          className,
        )}
      >
        {visualState === "resolvedElsewhere" ? (
          <Smartphone aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
        ) : (
          <CheckCircle2 aria-hidden="true" className="size-3.5 flex-none text-status-done" />
        )}
        <span data-slot="decision-resolved-text" className="min-w-0 truncate text-fg-muted">
          {resolvedInfo.text}
        </span>
        {taskLabel && (
          <span className="flex-none font-mono text-caption text-fg-subtle">{taskLabel}</span>
        )}
        {timeLabel && (
          <span className="ml-auto flex-none text-caption text-fg-subtle">{timeLabel}</span>
        )}
      </section>
    );
  }

  function submitInlineCompose() {
    const trimmed = draft.trim();
    if (!trimmed || disabled) return;
    if (composeMode === "reply") {
      if (card.kind === "question" && onAnswer && !onReply) {
        onAnswer({ kind: "text", text: trimmed });
      } else {
        onReply?.(trimmed);
      }
    } else if (composeMode === "decline") {
      onAnswer?.({ decision: "reject", note: trimmed });
    } else if (composeMode === "retry_direction") {
      onAnswer?.({ decision: "retry_direction", instruction: trimmed });
    } else if (composeMode === "request_changes") {
      onAnswer?.({ decision: "request_changes", note: trimmed });
    }
    setDraft("");
    setComposeMode(null);
  }

  function approve() {
    if (disabled || review?.state !== "ready") return;
    onAnswer?.({ decision: "approve", fullTextOpened: true });
  }

  function handleCardKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (disabled) return;
    const isExplicitCmdEnter = (event.metaKey || event.ctrlKey) && event.key === "Enter";
    if (card.kind === "guardrail") {
      if (isExplicitCmdEnter && composeMode === null) {
        event.preventDefault();
        approve();
      }
      return;
    }
    if (card.kind === "delivery" && isExplicitCmdEnter && composeMode === null) {
      event.preventDefault();
      onAnswer?.({ decision: "approve_merge" });
    }
  }

  const turnError = card.kind === "error" && isTurnErrorCard(card) ? card.payload : undefined;
  const hasTerminal =
    onOpenTerminal !== undefined &&
    (card.kind === "guardrail" ||
      (card.kind === "error" && turnError === undefined) ||
      (card.kind === "delivery" && card.payload.terminalRef !== undefined) ||
      (card.kind === "question" && card.payload.terminalRef !== undefined));

  const headerMeta = isStale
    ? ""
    : card.kind === "error"
      ? (card.payload.meta ?? timeLabel ?? "")
      : card.kind === "delivery"
        ? (card.payload.elapsedLabel ?? timeLabel ?? "")
        : (timeLabel ?? "");

  return (
    <section
      data-slot="bot-decision-card"
      data-card-id={card.id}
      data-task-id={card.taskId}
      data-kind={card.kind}
      data-state={visualState}
      tabIndex={
        (card.kind === "guardrail" || card.kind === "delivery") && !disabled ? 0 : undefined
      }
      onKeyDown={handleCardKeyDown}
      aria-label={`${kindLabel}${taskLabel ? ` ${taskLabel}` : ""} ${card.payload.title}`}
      className={cn(
        "box-border flex w-full max-w-160 flex-col gap-3 rounded-card p-3.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
        isStale
          ? "bg-surface-card-dim text-fg-muted ring-1 ring-line-hair"
          : card.kind === "guardrail"
            ? "bg-surface-card text-fg ring-1 ring-status-attention-ring"
            : "bg-surface-card text-fg ring-[0.5px] ring-line-hair",
        className,
      )}
    >
      {/* Header */}
      <header
        data-slot="bot-decision-card-header"
        className={cn(
          "flex min-w-0 items-center gap-2",
          // The title names what is approved, so it wraps instead of being cut.
          card.kind === "guardrail" && "flex-wrap",
        )}
      >
        <span
          className={cn(
            "inline-flex flex-none items-center gap-1.5 text-label font-semibold",
            toneClass,
          )}
        >
          <KindIcon kind={card.kind} />
          <span>{kindLabel}</span>
        </span>
        {taskLabel && (
          <span className="flex-none font-mono text-caption text-fg-subtle">{taskLabel}</span>
        )}
        <h3
          className={cn(
            "m-0 min-w-0 text-body font-semibold",
            card.kind === "guardrail" ? "wrap-anywhere" : "truncate",
            isStale ? "text-fg-muted" : "text-fg",
          )}
        >
          {card.payload.title}
        </h3>
        <span className="flex-1" />
        {card.kind === "delivery" &&
          (card.payload.additions !== undefined || card.payload.deletions !== undefined) && (
            <span className={cn("flex-none font-mono text-caption", isStale && "opacity-70")}>
              <span className="text-fg-diff-added">+{card.payload.additions ?? 0}</span>{" "}
              <span className="text-fg-diff-removed">−{card.payload.deletions ?? 0}</span>
            </span>
          )}
        {headerMeta && <span className="flex-none text-label text-fg-subtle">{headerMeta}</span>}
        {card.kind === "delivery" && hasTerminal && (
          <button
            type="button"
            disabled={disabled}
            data-slot="decision-open-terminal"
            onClick={onOpenTerminal}
            className="inline-flex h-6.5 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-regular px-3 text-label font-medium text-fg transition-colors outline-none hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:text-fg-disabled"
          >
            <Terminal aria-hidden="true" className="size-3.5" />
            <span>Open terminal</span>
          </button>
        )}
      </header>

      {/* Expired / Stale banner */}
      {isStale && (
        <p
          data-slot="decision-stale-banner"
          className="m-0 flex items-center gap-1.5 rounded-inner bg-fill-faint px-2.5 py-1.5 text-label text-fg-muted"
        >
          <Ban aria-hidden="true" className="size-3.5 flex-none" />
          <span>{card.staleReason ?? "Expired · request is no longer active"}</span>
        </p>
      )}

      <DecisionBody
        card={card}
        review={review}
        cause={cause}
        onShowFullText={() => setOpenedText(textKey)}
        isStale={isStale}
        disabled={disabled}
        botName={botName}
        settingContent={settingContent}
        previewBusy={previewBusy}
        onAnswer={onAnswer}
        onTyped={() => (onStartReply ? onStartReply() : setComposeMode("reply"))}
        onOpenPreview={onOpenPreview}
        onWakePreview={onWakePreview}
        onOpenFileDiff={onOpenFileDiff}
        onOpenMedia={onOpenMedia}
      />

      {/* Inline input for Reply / Decline with note / Try another approach / Request changes */}
      {composeMode !== null && !disabled && (
        <div
          data-slot="decision-inline-form"
          className="flex items-center gap-2 rounded-inner bg-surface-card-dim p-2 ring-1 ring-line-hair"
        >
          <input
            type="text"
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submitInlineCompose();
              } else if (event.key === "Escape") {
                setComposeMode(null);
                setDraft("");
              }
            }}
            aria-label={
              composeMode === "decline"
                ? "Reason for declining"
                : composeMode === "retry_direction"
                  ? "New direction"
                  : composeMode === "request_changes"
                    ? "Requested changes"
                    : "Reply to decision"
            }
            placeholder={
              composeMode === "decline"
                ? "Explain why to decline…"
                : composeMode === "retry_direction"
                  ? "Describe another approach to try…"
                  : composeMode === "request_changes"
                    ? "Describe the changes you want…"
                    : "Reply directly to this task…"
            }
            className="h-7 min-w-0 flex-1 rounded-capsule border-0 bg-surface-popover px-3 text-body text-fg ring-1 ring-line-hair outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
          />
          <InlineCancel setComposeMode={setComposeMode} setDraft={setDraft} />
          <button
            type="button"
            disabled={draft.trim().length === 0}
            onClick={submitInlineCompose}
            className={cn(BTN_BASE, "bg-fill-primary text-fg-on-primary hover:opacity-90")}
          >
            Send
          </button>
        </div>
      )}

      <DecisionActions
        card={card}
        review={review}
        onApprove={approve}
        isStale={isStale}
        disabled={disabled}
        hasTerminal={hasTerminal}
        turnError={turnError}
        onAnswer={onAnswer}
        onOpenTerminal={onOpenTerminal}
        onOpenModelSettings={onOpenModelSettings}
        onOpenBotSettings={cause?.kind === "outside_text" ? onOpenBotSettings : undefined}
        onStartReply={onStartReply}
        setComposeMode={setComposeMode}
      />
    </section>
  );
}

function InlineCancel({
  setComposeMode,
  setDraft,
}: {
  setComposeMode: Dispatch<SetStateAction<InlineComposeMode>>;
  setDraft: Dispatch<SetStateAction<string>>;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        setComposeMode(null);
        setDraft("");
      }}
      className={cn(BTN_BASE, "bg-transparent font-medium text-fg-muted hover:bg-fill-hover")}
    >
      Cancel
    </button>
  );
}
