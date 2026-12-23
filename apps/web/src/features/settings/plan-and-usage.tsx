import type { BotSummary } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import {
  formatCloudEnvironmentStatusLabel,
  formatCloudHours,
  formatQuotaResetTime,
} from "@sigo/cloud-environments/headless";
import { useNavigate } from "@tanstack/react-router";
import { Clock, Cloud } from "lucide-react";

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

/** From this share of a limit, usage that grows by itself turns `status-attention` (decision 0165). */
const NEAR_LIMIT = 0.8;

/**
 * Bar color rule (decision 0165): limits filled one at a time (`slot`: Workspaces, Bots, Routines, custom MCP servers)
 * stay neutral even when full; usage that grows by itself and can stop work (`use`: Active Tasks, Storage, Cloud
 * computer time) warns from `NEAR_LIMIT`.
 */
export function meterWarns(kind: "slot" | "use", ratio: number): boolean {
  return kind === "use" && ratio >= NEAR_LIMIT;
}

/** `0.4 h`, the board's compact unit, with the shared rounding of `formatCloudHours`. */
function shortHours(seconds: number): string {
  return formatCloudHours(seconds).replace(/ hours?$/, " h");
}

/** One cell of the usage grid: name and count on one line, a full-width meter under it (DeskPlanUsage). */
function UsageMeter({
  name,
  kind,
  used,
  limit,
  value,
  title,
}: {
  name: string;
  kind: "slot" | "use";
  used: number;
  limit: number;
  value: string;
  title?: string | undefined;
}) {
  const ratio = limit > 0 ? Math.min(1, Math.max(0, used / limit)) : 1;
  const warn = meterWarns(kind, ratio);
  return (
    <SettingsRow
      layout="stacked"
      data-slot="plan-usage-meter"
      title={title}
      className="gap-2 pt-3 pb-3.5"
      label={
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <span
            className={cn(
              "flex-none text-right text-label whitespace-nowrap tabular-nums",
              warn ? "font-semibold text-status-attention" : "text-fg-muted",
            )}
          >
            {value}
          </span>
        </span>
      }
    >
      <span
        role="meter"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        aria-valuetext={value}
        className="block h-1 w-full overflow-hidden rounded-capsule bg-fill-strong"
      >
        <span
          data-slot="plan-usage-bar"
          data-warn={warn}
          className={cn(
            "block h-full rounded-capsule",
            used > 0 && "min-w-0.75",
            warn ? "bg-status-attention" : "bg-fg-subtle",
          )}
          style={{ width: `${Math.round(ratio * 100)}%` }}
        />
      </span>
    </SettingsRow>
  );
}

/** Cloud computers on the account: state leads the second line, then the Bots on it (decision 0165 row anatomy). */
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
        leading={<Cloud aria-hidden="true" className="size-3.75 text-fg-muted" />}
        label={<span className="block truncate">{env.name}</span>}
        description={
          <span className="flex min-w-0 items-center gap-1.5">
            <StatusDot status={dotStatus} variant="dot" />
            <span className="truncate">
              {formatCloudEnvironmentStatusLabel(env.state, locked)} ·{" "}
              {envBots.length > 0
                ? `Used by ${envBots.map((bot) => bot.name).join(", ")}`
                : "No Bot uses it yet"}
            </span>
          </span>
        }
      />
    );
  });
}

/** Free lacks the cloud computer: its own short group, with Compare plans beside the heading (DeskPlanUsage). */
function NotIncluded({ onComparePlans }: { onComparePlans: (() => void) | undefined }) {
  return (
    <SettingsSection
      title="Not included on Free"
      actions={
        onComparePlans && (
          <Button
            type="button"
            variant="link"
            size="small"
            className="h-auto px-0 font-medium"
            onClick={onComparePlans}
          >
            Compare plans
          </Button>
        )
      }
    >
      <SettingsGroup>
        <SettingsRow
          data-slot="plan-cloud-unavailable"
          label="Cloud computer"
          description="Keeps Bots working while this computer sleeps"
        >
          <span className="text-label whitespace-nowrap text-fg-subtle">
            Pro 1 h a day, Max 4 h
          </span>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}

/**
 * Pure presentation for Settings -> `Plan and usage` (DeskPlanUsage board, decisions 0164 and 0165, ADR-0046). The plan
 * is the page's one filled block, bleeding by its own padding so its text sits on the column edge; its main button is
 * the one primary action when it upgrades. Usage shows what the code meters today, cloud computer time; the board's
 * Workspace, Task, Bot, Routine, MCP and storage limits wait for ADR-0044.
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
    ? "For one person getting started"
    : `Includes ${formatCloudHours(usage.limitSeconds)} of cloud computer time a day`;
  const resetsAt = formatQuotaResetTime(usage.resetsAt);

  function handlePlanAction() {
    if (isFree) onUpgradeToPro?.();
    else if (upgradeToMax) (onUpgradeToMax ?? onUpgradeToPro)?.();
    else onManageSubscription?.();
  }

  return (
    <div
      data-slot="plan-and-usage"
      data-plan-state={isFree ? "free" : isExhausted ? "quotaExhausted" : usage.plan}
      className="flex flex-col gap-8"
    >
      <section
        aria-label="Current plan"
        data-slot="plan-block"
        className="ring-hairline -mx-4.5 flex flex-col rounded-card bg-fill-faint px-4.5 py-4 ring-line-hair ring-inset"
      >
        <div className="flex items-center gap-4">
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            {/* shortcut: the board's 20/26 plan name has no type token yet; title-lg (18/24) until one lands. */}
            <span className="flex items-center gap-2 text-title-lg font-semibold tracking-[-0.01em] text-fg">
              {planName}
              {isExhausted && (
                <span
                  data-slot="plan-tag"
                  className="inline-flex h-4.5 items-center rounded-capsule bg-fill-strong px-1.75 text-caption font-semibold tracking-normal text-status-attention"
                >
                  Used up today
                </span>
              )}
            </span>
            <span className="text-label text-fg-muted">{planDesc}</span>
          </span>
          {!isFree && onComparePlans && (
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
            variant={primary ? "primary" : "secondary"}
            className={cn(primary && "font-semibold")}
            disabled={updatingPlan}
            data-slot="plan-action-button"
            onClick={handlePlanAction}
          >
            {isFree ? "Upgrade to Pro" : upgradeToMax ? "Upgrade to Max" : "Manage billing"}
          </Button>
        </div>
        {isExhausted && (
          <p
            data-slot="plan-exhausted-note"
            className="m-0 mt-3.5 flex gap-2 border-t border-line-hair pt-3 text-label text-fg-muted"
          >
            <Clock aria-hidden="true" className="mt-px size-3.5 flex-none text-fg-subtle" />
            <span>
              Bots on the cloud computer are paused and new events wait until {resetsAt}. History,
              tasks, delivery evidence and terminals stay viewable, or move a Bot back to this
              computer to keep it running.
            </span>
          </p>
        )}
      </section>

      {(!isFree || usage.environments.length > 0) && (
        <SettingsSection title="Usage">
          {!isFree && (
            <SettingsGroup className="grid grid-cols-2 gap-x-8">
              <UsageMeter
                name="Cloud computer time"
                kind="use"
                used={usage.usedSeconds}
                limit={usage.limitSeconds}
                value={`${shortHours(usage.usedSeconds)} of ${shortHours(usage.limitSeconds)}`}
                title={`Today · resets at ${resetsAt} · fair use, not sold separately`}
              />
            </SettingsGroup>
          )}
          {usage.environments.length > 0 && (
            <SettingsGroup>
              <CloudEnvironmentRows
                usage={usage}
                locked={isFree || isExhausted}
                botsByEnvironment={botsByEnvironment}
              />
            </SettingsGroup>
          )}
        </SettingsSection>
      )}

      {isFree && <NotIncluded onComparePlans={onComparePlans} />}

      <div className="-mt-2 flex flex-col gap-1 text-label text-fg-subtle">
        <p className="m-0">Guests never count toward a limit, and inviting people is free</p>
        <p className="m-0">
          AI models aren't part of any plan. Bots use your coding plan or your own API key
          {onOpenModels && (
            <>
              {" "}
              <button
                type="button"
                data-slot="plan-models-link"
                onClick={onOpenModels}
                className="cursor-pointer rounded-inner border-0 bg-transparent p-0 font-medium text-accent underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
              >
                Open Models
              </button>
            </>
          )}
        </p>
      </div>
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
