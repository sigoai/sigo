import { automationSettingDetailsSchema, formatCooldownLabel } from "@sigo/routines/contract";
import { formatModelSlotLabel, formatTriggerKindLabel } from "@sigo/routines/headless";
import { Activity, Clock, Webhook } from "lucide-react";

function TriggerKindIcon({ kind }: { readonly kind: "schedule" | "condition" | "webhook" }) {
  if (kind === "schedule") return <Clock aria-hidden="true" className="size-3.5 text-fg-muted" />;
  if (kind === "condition") {
    return <Activity aria-hidden="true" className="size-3.5 text-fg-muted" />;
  }
  return <Webhook aria-hidden="true" className="size-3.5 text-fg-muted" />;
}

/**
 * Inline `Triggers and automations` body for a conversational `SettingsCard` (`settingKind: "automation"`).
 * Renders Bot-proposed routine create/update/toggle/delete summaries for explicit user confirmation.
 */
export function AutomationCardBody({
  details,
}: {
  readonly details?: Record<string, unknown> | undefined;
}) {
  const parsed = automationSettingDetailsSchema.safeParse(details);
  if (!parsed.success) return null;
  const info = parsed.data;

  return (
    <div
      data-slot="automation-setting-body"
      data-proposal-action={info.action}
      data-trigger-kind={info.triggerKind}
      className="flex flex-col gap-2 rounded-inner bg-surface-card-dim px-3 py-2.5 ring-1 ring-line-hair"
    >
      <div className="flex items-center gap-2">
        <span className="grid size-6 flex-none place-items-center rounded-tile bg-fill-segment">
          <TriggerKindIcon kind={info.triggerKind} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-body font-medium text-fg">{info.name}</span>
          <span className="truncate font-mono text-label text-fg-subtle">
            {info.triggerSummary}
          </span>
        </div>
        <span className="rounded-capsule bg-fill-chip px-2 py-0.5 text-caption font-medium text-fg-muted">
          {formatTriggerKindLabel(info.triggerKind)}
        </span>
      </div>

      <p className="m-0 text-label leading-4.5 whitespace-pre-wrap text-fg-muted">
        {info.instructions}
      </p>

      <div className="flex flex-wrap items-center gap-2 text-label text-fg-subtle">
        <span>{formatModelSlotLabel(info.modelSlot)}</span>
        <span>·</span>
        <span>{formatCooldownLabel(info.cooldownMs)}</span>
        {info.expectedVersion !== undefined && (
          <>
            <span>·</span>
            <span className="font-mono">v{info.expectedVersion}</span>
          </>
        )}
      </div>
    </div>
  );
}
