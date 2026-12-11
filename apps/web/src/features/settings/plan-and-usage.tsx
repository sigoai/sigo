import type { BotSummary } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import {
  formatCloudEnvironmentStatusLabel,
  formatCloudHours,
  formatQuotaResetTime,
} from "@sigo/cloud-environments/headless";
import { Cloud, Laptop, Lock } from "lucide-react";

import { Button, cn, StatusDot, toast } from "../../ui/index.ts";
import { useAccountBots } from "../bots/bots-api.ts";
import { useCloudUsage } from "../cloud/cloud-api.ts";

/** Pure view props for `PlanAndUsageView` (shared by the Settings modal and unit/Gallery tests). */
export interface PlanAndUsageViewProps {
  readonly usage: CloudUsageSummary | undefined;
  readonly signedIn: boolean;
  readonly loading?: boolean | undefined;
  readonly botsByEnvironment?: ReadonlyMap<string, readonly BotSummary[]> | undefined;
  readonly updatingPlan?: boolean | undefined;
  readonly onUpgradeToPro?: (() => void) | undefined;
  readonly onUpgradeToMax?: (() => void) | undefined;
  readonly onManageSubscription?: (() => void) | undefined;
}

/**
 * Pure presentation for Settings -> `Plan and usage` (DeskPlanUsage board, ADR-0046, Decision 0054).
 * Covers `free`, `pro`, `max`, `quotaExhausted`, and local-only signed-out states cleanly.
 */
export function PlanAndUsageView({
  usage,
  signedIn,
  loading = false,
  botsByEnvironment,
  updatingPlan = false,
  onUpgradeToPro,
  onUpgradeToMax,
  onManageSubscription,
}: PlanAndUsageViewProps) {
  if (!signedIn) {
    return (
      <div data-slot="plan-and-usage" className="flex flex-col gap-5.5">
        <section aria-label="Current plan" className="flex flex-col gap-2">
          <h3 className="m-0 ml-3 text-label font-semibold text-fg-subtle">Current plan</h3>
          <div className="overflow-hidden rounded-card bg-fill-regular">
            <div className="flex min-h-11 items-center gap-3 px-4 py-3">
              <Laptop aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
              <span className="flex-1 text-body text-fg-muted">
                Local environments are free forever: Bots, terminals and Inbox on this computer
                don&apos;t count toward usage time. Sign in under Account and devices to use cloud
                computers.
              </span>
            </div>
          </div>
        </section>
      </div>
    );
  }

  if (loading || !usage) {
    return (
      <div
        data-slot="plan-and-usage"
        role="status"
        className="flex flex-col gap-3 rounded-card bg-fill-regular p-4 text-body text-fg-muted"
      >
        Loading plan and usage…
      </div>
    );
  }

  const isFree = usage.plan === "free";
  const isMax = usage.plan === "max";
  const isExhausted = !isFree && usage.exhausted;
  const pct = isFree ? 0 : Math.min(100, Math.max(0, Math.round(usage.usageRatio * 100)));
  const planName = isFree ? "Free" : isMax ? "Max" : "Pro";
  const planTag = isExhausted ? "Used up today" : "";
  const usedText = formatCloudHours(usage.usedSeconds);
  const totalText = formatCloudHours(usage.limitSeconds);
  const planDesc = isFree
    ? "Cloud computer is not included on Free. Upgrade to Pro for 1 hour a day or Max for 4 hours a day."
    : `Includes ${totalText} of cloud computer time a day, resetting daily`;
  const planBtn = isFree
    ? "Upgrade to Pro"
    : isExhausted && !isMax
      ? "Upgrade to Max"
      : "Manage subscription";
  const primaryCta = isFree || (isExhausted && !isMax);
  const usageTitle = isFree ? "Cloud computer" : "Cloud computer today";
  const resetTimeLabel = formatQuotaResetTime(usage.resetsAt);
  const resetNote = `Resets at ${resetTimeLabel} · fair use, not sold separately`;

  function handlePlanAction() {
    if (isFree) {
      onUpgradeToPro?.();
    } else if (isExhausted && !isMax) {
      (onUpgradeToMax ?? onUpgradeToPro)?.();
    } else {
      onManageSubscription?.();
    }
  }

  return (
    <div
      data-slot="plan-and-usage"
      data-plan-state={isFree ? "free" : isExhausted ? "quotaExhausted" : usage.plan}
      className="flex flex-col gap-5.5"
    >
      {/* Current plan */}
      <section aria-label="Current plan" className="flex flex-col gap-2">
        <h3 className="m-0 ml-3 text-label font-semibold text-fg-subtle">Current plan</h3>
        <div className="overflow-hidden rounded-card bg-fill-regular">
          <div className="flex min-h-11 items-center gap-3 px-4 py-3">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-2 text-body font-semibold text-fg">
                <span>{planName}</span>
                {planTag && (
                  <span
                    data-slot="plan-tag"
                    className="inline-flex h-4.5 items-center rounded-capsule bg-fill-strong px-1.75 text-caption font-semibold text-fg-muted"
                  >
                    {planTag}
                  </span>
                )}
              </span>
              <span className="text-label text-fg-subtle">{planDesc}</span>
            </span>
            <Button
              type="button"
              size="small"
              variant={primaryCta ? "accent" : "secondary"}
              disabled={updatingPlan}
              data-slot="plan-action-button"
              onClick={handlePlanAction}
            >
              {planBtn}
            </Button>
          </div>
          <div className="ml-4 flex min-h-11 items-center gap-3 border-t border-line-hair py-3 pr-4">
            <Laptop aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
            <span className="flex-1 text-body text-fg-muted">
              Local environments are free forever: Bots, terminals and Inbox on this computer
              don&apos;t count toward usage time
            </span>
          </div>
        </div>
      </section>

      {/* Daily cloud computer usage */}
      <section aria-label={usageTitle} className="flex flex-col gap-2">
        <h3 className="m-0 ml-3 text-label font-semibold text-fg-subtle">{usageTitle}</h3>
        <div className="rounded-card bg-fill-regular p-4">
          {isFree ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-body text-fg-muted">
                Run Bots while your computer sleeps with Pro (1 hour a day) or Max (4 hours a day).
              </span>
              <span
                data-slot="plan-cloud-unavailable"
                className="flex-none text-label font-medium text-fg-subtle"
              >
                Not on Free
              </span>
            </div>
          ) : (
            <>
              <div className="flex items-baseline gap-2">
                <span
                  data-slot="plan-used-hours"
                  className="text-display font-semibold text-fg tabular-nums"
                >
                  {usedText}
                </span>
                <span className="text-body text-fg-muted">/ {totalText}</span>
                <span className="flex-1" />
                <span className="text-label text-fg-subtle">{resetNote}</span>
              </div>
              <div
                role="progressbar"
                aria-label={usageTitle}
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
                className="mt-2.5 h-1.5 overflow-hidden rounded-capsule bg-fill-strong"
              >
                <div
                  data-slot="plan-usage-bar"
                  className={cn(
                    "h-full rounded-capsule transition-all",
                    isExhausted ? "bg-fg-muted" : "bg-accent",
                  )}
                  style={{ width: `${pct}%` }}
                />
              </div>
              {isExhausted && (
                <p
                  data-slot="plan-exhausted-note"
                  className="mt-3 mb-0 flex items-start gap-2 text-label text-fg-muted"
                >
                  <Lock aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
                  <span>
                    Today&apos;s cloud computer time is used up. Bots on the cloud computer are
                    paused and new events are queued until {resetTimeLabel}. History, tasks,
                    delivery evidence and terminals stay viewable; you can also move the Bot back to
                    this computer to keep it running.
                  </span>
                </p>
              )}
            </>
          )}
        </div>
      </section>

      {/* Cloud environments status list */}
      <section aria-label="Cloud computer status" className="flex flex-col gap-2">
        <h3 className="m-0 ml-3 text-label font-semibold text-fg-subtle">Cloud computer</h3>
        <div className="overflow-hidden rounded-card bg-fill-regular">
          {usage.environments.length === 0 ? (
            <div className="flex min-h-11 items-center gap-3 px-4 py-3 text-body text-fg-muted">
              <Cloud aria-hidden="true" className="size-4 flex-none text-fg-muted" />
              <span>
                {isFree
                  ? "Upgrade to Pro or Max to run Bots on a cloud computer."
                  : "No cloud computer yet. It is created automatically when you place a Bot in the cloud."}
              </span>
            </div>
          ) : (
            usage.environments.map((env, index) => {
              const envBots = botsByEnvironment?.get(env.environmentId) ?? [];
              const botsSummary =
                envBots.length > 0 ? envBots.map((bot) => bot.name).join(", ") : "No Bot in use";
              const envLocked = isFree || isExhausted;
              const statusLabel = formatCloudEnvironmentStatusLabel(env.state, envLocked);
              const dotStatus =
                !envLocked && env.state === "running"
                  ? "done"
                  : !envLocked && env.state === "waking"
                    ? "active"
                    : "idle";
              return (
                <div
                  key={env.environmentId}
                  data-slot="plan-cloud-env-row"
                  data-environment-id={env.environmentId}
                  data-cloud-state={envLocked ? "paused" : env.state}
                  className={cn(
                    "flex min-h-11 items-center gap-3 py-3 pr-4",
                    index === 0 ? "pl-4" : "ml-4 border-t border-line-hair",
                  )}
                >
                  <Cloud aria-hidden="true" className="size-4 flex-none text-fg-muted" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-body font-medium text-fg">{env.name}</span>
                    <span className="truncate text-label text-fg-subtle">{botsSummary}</span>
                  </span>
                  <span className="flex flex-none items-center gap-1.5 text-label text-fg-muted">
                    <StatusDot status={dotStatus} variant="dot" />
                    <span>{statusLabel}</span>
                  </span>
                </div>
              );
            })
          )}
        </div>
        <span className="ml-3 text-label text-fg-subtle">
          Sleep and wake are automatic: it sleeps after 30 min of no use and wakes within seconds
          when an event arrives.
        </span>
      </section>
    </div>
  );
}

/** Connected Settings -> `Plan and usage` panel backed by `useCloudUsage` (read-only billing guidance per ADR-0046). */
export function PlanAndUsagePanel() {
  const { signedIn, data: usage, isPending } = useCloudUsage();
  const cloudEnvIds = (usage?.environments ?? []).map((env) => env.environmentId);
  const { bots } = useAccountBots(cloudEnvIds);

  const botsByEnvironment = new Map<string, BotSummary[]>();
  for (const bot of bots) {
    const existing = botsByEnvironment.get(bot.environmentId);
    if (existing) existing.push(bot);
    else botsByEnvironment.set(bot.environmentId, [bot]);
  }

  return (
    <PlanAndUsageView
      usage={usage}
      signedIn={signedIn}
      loading={isPending}
      botsByEnvironment={botsByEnvironment}
      onUpgradeToPro={() => {
        toast.info(
          "Pro (1 hour a day) and Max (4 hours a day) plans are managed through your Sigo account billing portal. Local computers remain free forever.",
        );
      }}
      onUpgradeToMax={() => {
        toast.info(
          "Max plan (4 hours of cloud computer time a day) is managed through your Sigo account billing portal, or move a Bot back to this computer anytime.",
        );
      }}
      onManageSubscription={() => {
        toast.info("Subscription billing is managed through your Sigo account.");
      }}
    />
  );
}
