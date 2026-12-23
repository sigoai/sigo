import { Lock } from "lucide-react";

import { Button } from "../../ui/index.ts";

export const BOT_STATUS_CARD =
  "ring-hairline m-2 ml-3 flex min-h-0 min-w-0 max-w-none flex-1 flex-col overflow-hidden rounded-panel bg-surface-card p-0 shadow-rest ring-line-hair";

export const BOT_SESSION_CARD =
  "ring-hairline flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-panel bg-surface-card p-0 shadow-rest ring-line-hair";

/**
 * Offline strip rendered directly above the composer when a local Bot's computer is offline (DeskBotChat `env=localOffline`).
 */
export function BotOfflineStrip({
  computerName,
  queuedCount,
  onMoveToCloud,
}: {
  readonly computerName: string;
  readonly queuedCount: number;
  readonly onMoveToCloud: () => void;
}) {
  const queuedPhrase =
    queuedCount > 0
      ? `${computerName} offline · ${queuedCount} ${queuedCount === 1 ? "event" : "events"} queued; resumes when back online`
      : `${computerName} offline; resumes when back online`;
  return (
    <div
      role="status"
      data-slot="bot-offline-strip"
      className="flex min-h-10 items-center gap-2.5 rounded-capsule bg-fill-regular py-1.5 pr-1.5 pl-3.5 text-label text-fg-muted"
    >
      <span
        aria-hidden="true"
        className="size-1.5 flex-none rounded-capsule border border-fg-subtle"
      />
      <span className="min-w-0 flex-1">{queuedPhrase}</span>
      <button
        type="button"
        data-slot="bot-move-to-cloud-button"
        onClick={onMoveToCloud}
        className="h-7 flex-none cursor-pointer rounded-capsule border-0 bg-surface-popover px-3.5 text-label font-semibold text-fg shadow-rest ring-1 ring-line-hair transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        Move to cloud environment
      </button>
    </div>
  );
}

/**
 * 100% daily quota lock card replacing the composer while keeping history, tasks,
 * delivery evidence, and terminals viewable (DeskBotChat `env=quotaExhausted`, ADR-0046, Decision 0054).
 */
export function BotQuotaLockCard({
  botName,
  resetTimeLabel,
  onViewPlans,
  onMoveBackToLocal,
}: {
  readonly botName: string;
  readonly resetTimeLabel?: string | undefined;
  readonly onViewPlans: () => void;
  readonly onMoveBackToLocal: () => void;
}) {
  const title = `Today's cloud computer time is used up; ${botName} paused`;
  const body = `New events are queued${resetTimeLabel ? ` and resume at ${resetTimeLabel}` : " and resume tomorrow"}. History, tasks, delivery evidence and terminals stay viewable.`;
  return (
    <section
      aria-label={`${botName} paused`}
      data-slot="bot-quota-lock-card"
      className="flex flex-col gap-3 rounded-card bg-surface-popover p-4.5 shadow-rest ring-1 ring-line-hair"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="grid size-8 flex-none place-items-center rounded-capsule bg-fill-regular text-fg-muted"
        >
          <Lock className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-body-lg font-semibold text-fg">{title}</span>
          <span className="text-body text-fg-muted">{body}</span>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="small"
          variant="secondary"
          data-slot="bot-view-plans-button"
          onClick={onViewPlans}
        >
          View plans
        </Button>
        <Button
          type="button"
          size="small"
          variant="primary"
          data-slot="bot-move-to-local-button"
          onClick={onMoveBackToLocal}
        >
          Move back to local
        </Button>
      </div>
    </section>
  );
}
