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

export interface NewBotRuntimeChoice {
  readonly defaultRuntime: "local" | "cloud";
  readonly cloudLocked: boolean;
  readonly cloudNote: string;
}

/**
 * Computes default Bot creation runtime choice per ADR-0046 and Design Decision 0054:
 * - Online local computer exists -> default to local.
 * - All local computers offline & paid daily cloud quota available -> default to cloud.
 * - Free plan or today's cloud time exhausted -> lock cloud option.
 */
export function resolveNewBotRuntimeChoice(input: {
  readonly hasOnlineLocal: boolean;
  readonly cloudUsage?: CloudUsageSummary | undefined;
}): NewBotRuntimeChoice {
  const usage = input.cloudUsage;
  const isFree = usage?.plan === "free";
  const cloudLocked = Boolean(usage && (isFree || usage.exhausted));
  const defaultRuntime: "local" | "cloud" =
    !input.hasOnlineLocal && usage !== undefined && !cloudLocked ? "cloud" : "local";

  let cloudNote = "Created automatically on first pick";
  if (usage) {
    if (isFree) {
      cloudNote = "Not on Free";
    } else if (cloudLocked) {
      cloudNote = "Today's cloud time used up";
    } else {
      const planLabel = usage.plan === "max" ? "Max" : "Pro";
      cloudNote = `${planLabel} · ${formatRemainingQuota(usage.remainingSeconds)} today`;
    }
  }

  return { defaultRuntime, cloudLocked, cloudNote };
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
