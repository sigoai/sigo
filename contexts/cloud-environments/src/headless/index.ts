import {
  CLOUD_ENVIRONMENTS_NAMESPACE,
  CLOUD_ENVIRONMENTS_TABLE_PREFIX,
  type CloudEnvironmentState,
  type CloudUsageSummary,
} from "../contract.ts";

export { CLOUD_ENVIRONMENTS_NAMESPACE, CLOUD_ENVIRONMENTS_TABLE_PREFIX };

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** Formats cloud runtime seconds as human-readable hours (e.g. `"0.8 hours"`, `"162 hours"`). */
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

/** Formats remaining cloud runtime seconds (e.g. `"4 h 12 min left"`, `"45 min left"`). */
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

/** Formats an ISO reset timestamp as `"Jan 1"`. */
export function formatQuotaResetDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return "next month";
  const month = MONTHS_SHORT[parsed.getUTCMonth()] ?? "Jan";
  return `${month} ${parsed.getUTCDate()}`;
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

export interface NewBotRuntimeChoice {
  readonly defaultRuntime: "local" | "cloud";
  readonly cloudLocked: boolean;
  readonly cloudNote: string;
}

/**
 * Computes default Bot creation runtime choice per Design Decision 0054:
 * - Online local computer exists -> default to local.
 * - All local computers offline & cloud quota available -> default to cloud with remaining trial/plan quota.
 * - Cloud quota exhausted -> lock cloud option and offer "Upgrade to Pro".
 */
export function resolveNewBotRuntimeChoice(input: {
  readonly hasOnlineLocal: boolean;
  readonly cloudUsage?: CloudUsageSummary | undefined;
}): NewBotRuntimeChoice {
  const usage = input.cloudUsage;
  const cloudLocked = Boolean(usage?.exhausted);
  const defaultRuntime: "local" | "cloud" =
    !input.hasOnlineLocal && usage !== undefined && !cloudLocked ? "cloud" : "local";

  let cloudNote = "Created automatically on first pick";
  if (usage) {
    if (cloudLocked) {
      cloudNote =
        usage.plan === "trial" || usage.trialEnded
          ? "Free trial used up"
          : "Monthly cloud hours used up";
    } else if (usage.plan === "trial") {
      cloudNote = `Free trial: ${formatRemainingQuota(usage.remainingSeconds)} · created automatically on first pick`;
    } else {
      cloudNote = `${formatRemainingQuota(usage.remainingSeconds)} this month · created automatically on first pick`;
    }
  }

  return { defaultRuntime, cloudLocked, cloudNote };
}

/**
 * Local-only users never see unsolicited cloud upgrade prompts (Decision 0054):
 * sidebar plan badges appear only when signed into an account with a cloud plan or cloud environment.
 */
export function shouldShowPlanBadge(input: {
  readonly signedIn: boolean;
  readonly cloudUsage?: CloudUsageSummary | undefined;
}): "Pro" | "Trial" | undefined {
  if (!input.signedIn || !input.cloudUsage) return undefined;
  if (input.cloudUsage.plan === "pro") return "Pro";
  if (input.cloudUsage.plan === "trial" && input.cloudUsage.environments.length > 0) {
    return "Trial";
  }
  return undefined;
}

export * from "./queries.ts";
