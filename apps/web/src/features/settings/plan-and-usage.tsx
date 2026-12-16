import type { BotSummary } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import {
  formatCloudEnvironmentStatusLabel,
  formatCloudHours,
  formatQuotaResetTime,
} from "@sigo/cloud-environments/headless";
import { useNavigate } from "@tanstack/react-router";
import { Cloud, Lock } from "lucide-react";

import {
  Button,
  cn,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  StatusDot,
  toast,
} from "../../ui/index.ts";
import { useAccountBots } from "../bots/bots-api.ts";
import { useCloudUsage } from "../cloud/cloud-api.ts";
import { settingsLink } from "./settings-links.ts";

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
  readonly onComparePlans?: (() => void) | undefined;
  readonly onOpenModels?: (() => void) | undefined;
}

// Usage counts plainly; a meter and the attention color appear only from 80% of a limit (DeskPlanUsage).
const NEAR_LIMIT = 0.8;

/** Local use never counts; this line replaces the board's Workspaces sentence until Workspace limits show here (ADR-0044). */
const LOCAL_FREE =
  "Local environments are free forever: Bots, terminals and Inbox on this computer don't count toward usage time.";

function CloudUsageRow({ usage }: { usage: CloudUsageSummary }) {
  if (usage.plan === "free")
    return (
      <SettingsRow label="Cloud computer" description="Run Bots while this computer sleeps">
        <span data-slot="plan-cloud-unavailable" className="text-label text-fg-subtle">
          Not on Free
        </span>
      </SettingsRow>
    );
  const ratio = Math.min(1, Math.max(0, usage.usageRatio));
  const near = ratio >= NEAR_LIMIT;
  return (
    <SettingsRow
      label="Cloud computer today"
      description={`Resets at ${formatQuotaResetTime(usage.resetsAt)} · fair use, not sold separately`}
    >
      {near && (
        <span
          role="meter"
          aria-label="Cloud computer today"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(ratio * 100)}
          className="h-1 w-16 overflow-hidden rounded-capsule bg-fill-strong"
        >
          <span
            data-slot="plan-usage-bar"
            className="block h-full rounded-capsule bg-status-attention"
            style={{ width: `${Math.round(ratio * 100)}%` }}
          />
        </span>
      )}
      <span
        className={cn(
          "min-w-24 text-right text-label whitespace-nowrap tabular-nums",
          near ? "font-semibold text-status-attention" : "text-fg-muted",
        )}
      >
        <span data-slot="plan-used-hours">{formatCloudHours(usage.usedSeconds)}</span> of{" "}
        {formatCloudHours(usage.limitSeconds)}
      </span>
    </SettingsRow>
  );
}

function CloudEnvironmentRows({
  usage,
  locked,
  botsByEnvironment,
}: {
  usage: CloudUsageSummary;
  locked: boolean;
  botsByEnvironment: ReadonlyMap<string, readonly BotSummary[]> | undefined;
}) {
  return usage.environments.map((env) => {
    const envBots = botsByEnvironment?.get(env.environmentId) ?? [];
    const dotStatus =
      !locked && env.state === "running"
        ? "done"
        : !locked && env.state === "waking"
          ? "active"
          : "idle";
    return (
      <SettingsRow
        key={env.environmentId}
        data-slot="plan-cloud-env-row"
        data-environment-id={env.environmentId}
        data-cloud-state={locked ? "paused" : env.state}
        className="gap-3"
        leading={<Cloud aria-hidden="true" className="size-3.75 text-fg-muted" />}
        label={<span className="block truncate">{env.name}</span>}
        description={
          envBots.length > 0 ? envBots.map((bot) => bot.name).join(", ") : "No Bot in use"
        }
      >
        <span className="flex items-center gap-1.5 text-label">
          <StatusDot status={dotStatus} variant="dot" />
          {formatCloudEnvironmentStatusLabel(env.state, locked)}
        </span>
      </SettingsRow>
    );
  });
}

/**
 * Pure presentation for Settings -> `Plan and usage` (DeskPlanUsage board, decision 0143, ADR-0046). The plan row's
 * main button is the page's one primary action when it upgrades; Compare plans is a quiet link. Usage shows what the
 * code meters today, cloud computer time; the board's Workspace, Task, Bot, Routine, MCP and storage limits wait for ADR-0044.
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
  onComparePlans,
  onOpenModels,
}: PlanAndUsageViewProps) {
  if (!signedIn)
    return (
      <div data-slot="plan-and-usage" className="flex flex-col gap-6">
        <SettingsSection title="Current plan">
          <SettingsGroup>
            <SettingsRow
              label="Local environments are free forever"
              description="Bots, terminals and Inbox on this computer don't count toward usage time. Sign in under Account and devices to use cloud computers."
            />
          </SettingsGroup>
        </SettingsSection>
      </div>
    );

  if (loading || !usage)
    return (
      <div data-slot="plan-and-usage" className="flex flex-col gap-6">
        <SettingsSection title="Current plan">
          <SettingsGroup role="status">
            <SettingsRow label={<span className="text-fg-muted">Loading plan and usage…</span>} />
          </SettingsGroup>
        </SettingsSection>
      </div>
    );

  const isFree = usage.plan === "free";
  const isMax = usage.plan === "max";
  const isExhausted = !isFree && usage.exhausted;
  const upgradeToMax = isExhausted && !isMax;
  const primary = isFree || upgradeToMax;
  const planName = isFree ? "Free" : isMax ? "Max" : "Pro";
  const planDesc = isFree
    ? "For one person getting started. Own one Workspace and join one more."
    : `Includes ${formatCloudHours(usage.limitSeconds)} of cloud computer time a day`;

  function handlePlanAction() {
    if (isFree) onUpgradeToPro?.();
    else if (upgradeToMax) (onUpgradeToMax ?? onUpgradeToPro)?.();
    else onManageSubscription?.();
  }

  return (
    <div
      data-slot="plan-and-usage"
      data-plan-state={isFree ? "free" : isExhausted ? "quotaExhausted" : usage.plan}
      className="flex flex-col gap-6"
    >
      <SettingsSection title="Current plan">
        <SettingsGroup>
          <SettingsRow
            className="min-h-15 gap-3"
            label={
              <span className="flex items-center gap-2 text-body-lg font-semibold">
                {planName}
                {isExhausted && (
                  <span
                    data-slot="plan-tag"
                    className="inline-flex h-4.5 items-center rounded-capsule bg-fill-strong px-1.75 text-caption font-semibold text-status-attention"
                  >
                    Used up today
                  </span>
                )}
              </span>
            }
            description={planDesc}
          >
            {onComparePlans && (
              <Button
                type="button"
                variant="ghost"
                size="small"
                className="text-fg-muted"
                onClick={onComparePlans}
              >
                Compare plans
              </Button>
            )}
            <Button
              type="button"
              size="small"
              variant={primary ? "accent" : "secondary"}
              className={cn(primary && "font-semibold")}
              disabled={updatingPlan}
              data-slot="plan-action-button"
              onClick={handlePlanAction}
            >
              {isFree ? "Upgrade to Pro" : upgradeToMax ? "Upgrade to Max" : "Manage billing"}
            </Button>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Usage" description={LOCAL_FREE}>
        <SettingsGroup>
          <CloudUsageRow usage={usage} />
          {isExhausted && (
            <SettingsRow
              data-slot="plan-exhausted-note"
              className="items-start gap-3"
              leading={<Lock aria-hidden="true" className="mt-0.5 size-3.5 text-fg-subtle" />}
              label={
                <span className="text-label text-fg-muted">
                  Bots on the cloud computer are paused and new events wait until{" "}
                  {formatQuotaResetTime(usage.resetsAt)}. History, tasks, delivery evidence and
                  terminals stay viewable, or move a Bot back to this computer to keep it running.
                </span>
              }
            />
          )}
          <CloudEnvironmentRows
            usage={usage}
            locked={isFree || isExhausted}
            botsByEnvironment={botsByEnvironment}
          />
        </SettingsGroup>
      </SettingsSection>

      {onOpenModels && (
        <SettingsSection title="AI models">
          <SettingsGroup>
            <button
              type="button"
              data-slot="plan-models-link"
              onClick={onOpenModels}
              className="flex min-h-row-comfy w-full cursor-pointer items-center gap-3 rounded-card border-0 bg-transparent px-3 py-2 text-left hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none focus-visible:ring-inset"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-body text-fg">Not included in a plan</span>
                <span className="text-label text-fg-subtle">
                  Bots use your coding plan or your own API key. Change it in Models.
                </span>
              </span>
              <svg
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="flex-none text-fg-subtle"
              >
                <path d="M6 3l5 5-5 5" />
              </svg>
            </button>
          </SettingsGroup>
        </SettingsSection>
      )}
    </div>
  );
}

function showPlans() {
  toast.info(
    "Pro (1 hour a day) and Max (4 hours a day) plans are managed through your Sigo account billing portal. Local computers remain free forever.",
  );
}

/** Connected Settings -> `Plan and usage` panel backed by `useCloudUsage` (read-only billing guidance per ADR-0046). */
export function PlanAndUsagePanel() {
  const navigate = useNavigate();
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
      onUpgradeToPro={showPlans}
      onComparePlans={showPlans}
      onUpgradeToMax={() => {
        toast.info(
          "Max plan (4 hours of cloud computer time a day) is managed through your Sigo account billing portal, or move a Bot back to this computer anytime.",
        );
      }}
      onManageSubscription={() => {
        toast.info("Subscription billing is managed through your Sigo account.");
      }}
      onOpenModels={() => void navigate(settingsLink("models", true))}
    />
  );
}
