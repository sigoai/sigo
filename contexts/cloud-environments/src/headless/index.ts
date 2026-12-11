import {
  CLOUD_ENVIRONMENTS_NAMESPACE,
  CLOUD_ENVIRONMENTS_TABLE_PREFIX,
  type CloudEnvironmentState,
  type CloudUsageSummary,
} from "../contract.ts";

export { CLOUD_ENVIRONMENTS_NAMESPACE, CLOUD_ENVIRONMENTS_TABLE_PREFIX };

/** Formats cloud runtime seconds as human-readable hours (e.g. `"0.8 hours"`, `"4 hours"`). */
export function formatCloudHours(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hours = safe / 3600;
  if (hours >= 10 || Number.isInteger(hours)) {
    const rounded = Math.round(hours);
    return `${rounded} ${rounded === 1 ? "hour" : "hours"}`;
  }
  const tenths = Math.round(hours * 10) / 10;
  return `${tenths.toFixed(1)} hours`;
}

/** Formats remaining cloud runtime seconds (e.g. `"4 h 12 min left"`, `"48 min left"`). */
export function formatRemainingQuota(remainingSeconds: number): string {
  const safe = Math.max(0, Math.floor(remainingSeconds));
  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes} min left`;
  }
  if (minutes === 0) {
    return `${hours} ${hours === 1 ? "hour" : "hours"} left`;
  }
  return `${hours} h ${minutes} min left`;
}

/** Formats a daily ISO reset timestamp in local wall-clock time (e.g. `"8:00"` or `"0:00"`). */
export function formatQuotaResetTime(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return "tomorrow";
  const hours = parsed.getHours();
  const minutes = String(parsed.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** Returns integer remaining percentage (0..100) for the 80% Bot home status notice. */
export function remainingQuotaPercent(usage: CloudUsageSummary): number {
  if (usage.exhausted || usage.limitSeconds <= 0) return 0;
  const pct = Math.round((usage.remainingSeconds / usage.limitSeconds) * 100);
  return Math.max(0, Math.min(100, pct));
}

/** Formats Cloud environment status text for Spaces headers and Plan and usage rows (Decision 0054). */
export function formatCloudEnvironmentStatusLabel(
  state: CloudEnvironmentState,
  quotaExhausted: boolean,
): string {
  if (quotaExhausted && state !== "running") return "Paused";
  if (state === "running") return "Running";
  if (state === "waking") return "Waking up";
  return "Hibernated";
}

export type NewBotUpgradeLabel = "Upgrade to Pro" | "Upgrade to Max";

export interface NewBotLocalCardModel {
  readonly title: string;
  readonly description: string;
  readonly note: string;
  readonly locked: false;
}

export interface NewBotCloudCardModel {
  readonly title: string;
  readonly description: string;
  readonly note: string;
  readonly noteTone: "muted" | "subtle";
  readonly locked: boolean;
  readonly upgradeLabel?: NewBotUpgradeLabel | undefined;
  readonly disabledReason?: string | undefined;
}

export interface NewBotRuntimeChoice {
  readonly defaultRuntime: "local" | "cloud";
  readonly cloudLocked: boolean;
  readonly cloudNote: string;
  readonly local: NewBotLocalCardModel;
  readonly cloud: NewBotCloudCardModel;
}

export interface ResolveNewBotRuntimeInput {
  readonly hasOnlineLocal: boolean;
  readonly computerName?: string | undefined;
  readonly agentName?: string | undefined;
  readonly agentDetected?: boolean | undefined;
  readonly cloudUsage?: CloudUsageSummary | undefined;
}

function formatDailyAllowance(limitSeconds: number): string {
  const safe = Math.max(0, limitSeconds);
  const hours = safe / 3600;
  if (Number.isInteger(hours)) {
    return `${hours} h a day`;
  }
  const tenths = Math.round(hours * 10) / 10;
  return `${tenths.toFixed(1)} h a day`;
}

function formatLocalCardNote(input: ResolveNewBotRuntimeInput): string {
  const computer = input.computerName?.trim() || "This computer";
  const status = input.hasOnlineLocal ? "online" : "offline";
  const base = `${computer} ${status}`;
  if (input.agentName === undefined && input.agentDetected === undefined) {
    return base;
  }
  const agentLabel = input.agentName?.trim() || "Claude Code";
  if (input.agentDetected === false) {
    return `${base} · ${agentLabel} not installed`;
  }
  return `${base} · ${agentLabel}`;
}

function buildCloudCardModel(usage: CloudUsageSummary | undefined): NewBotCloudCardModel {
  const baseDescription = "Keeps working while the computer sleeps";
  if (!usage || usage.plan === "free") {
    return {
      title: "Cloud computer",
      description: baseDescription,
      note: "Not on Free",
      noteTone: "subtle",
      locked: true,
      upgradeLabel: "Upgrade to Pro",
      disabledReason: "Cloud computer is not included on Free.",
    };
  }

  const description = `${baseDescription} · ${formatDailyAllowance(usage.limitSeconds)}`;
  if (usage.exhausted) {
    return {
      title: "Cloud computer",
      description,
      note: "Today's cloud time used up",
      noteTone: "subtle",
      locked: true,
      ...(usage.plan === "pro" && { upgradeLabel: "Upgrade to Max" as const }),
      disabledReason: "Today's cloud computer time is used up.",
    };
  }

  const planLabel = usage.plan === "max" ? "Max" : "Pro";
  return {
    title: "Cloud computer",
    description,
    note: `${planLabel} · ${formatRemainingQuota(usage.remainingSeconds)} today`,
    noteTone: "muted",
    locked: false,
  };
}

/**
 * Computes default Bot creation runtime choice and complete Local / Cloud computer card models
 * per DeskBotNew, ADR-0046, and Design Decision 0054:
 * - Online local computer exists -> default to local.
 * - All local computers offline & paid daily cloud quota available -> default to cloud.
 * - Unsigned, Free plan, or today's cloud time exhausted -> lock cloud option.
 */
export function resolveNewBotRuntimeChoice(input: ResolveNewBotRuntimeInput): NewBotRuntimeChoice {
  const local: NewBotLocalCardModel = {
    title: "Local",
    description: "Pauses when the computer sleeps",
    note: formatLocalCardNote(input),
    locked: false,
  };
  const cloud = buildCloudCardModel(input.cloudUsage);
  const defaultRuntime: "local" | "cloud" =
    !input.hasOnlineLocal && !cloud.locked ? "cloud" : "local";

  return {
    defaultRuntime,
    cloudLocked: cloud.locked,
    cloudNote: cloud.note,
    local,
    cloud,
  };
}

/**
 * Returns the user-facing reason why Bot creation is disabled, or `undefined` when allowed.
 * Local creation stays enabled even when the computer is offline or no local agent is installed.
 */
export function resolveNewBotCreateDisabledReason(input: {
  readonly name: string;
  readonly runtime: "local" | "cloud";
  readonly choice: NewBotRuntimeChoice;
}): string | undefined {
  if (!input.name.trim()) {
    return "Enter a name for this Bot.";
  }
  if (input.runtime === "cloud" && input.choice.cloud.locked) {
    return input.choice.cloud.disabledReason ?? "Cloud computer is unavailable.";
  }
  return undefined;
}

/**
 * Local-only and Free users never see unsolicited cloud upgrade badges (ADR-0046, Decision 0054):
 * sidebar plan badges appear only when signed into a paid Pro or Max plan.
 */
export function shouldShowPlanBadge(input: {
  readonly signedIn: boolean;
  readonly cloudUsage?: CloudUsageSummary | undefined;
}): "Pro" | "Max" | undefined {
  if (!input.signedIn || !input.cloudUsage) return undefined;
  if (input.cloudUsage.plan === "pro") return "Pro";
  if (input.cloudUsage.plan === "max") return "Max";
  return undefined;
}

export * from "./queries.ts";
