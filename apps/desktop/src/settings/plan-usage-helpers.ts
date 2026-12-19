export interface CloudEnvironmentUsageItem {
  readonly environmentId: string;
  readonly name: string;
  readonly state: "running" | "hibernated" | "waking";
  readonly activeBackupKey?: string | null;
  readonly updatedAt: number;
}

export interface CloudUsageSummaryData {
  readonly accountId: string;
  readonly day: string;
  readonly plan: string;
  readonly limitSeconds: number;
  readonly usedSeconds: number;
  readonly remainingSeconds: number;
  readonly usageRatio: number;
  readonly warning80: boolean;
  readonly exhausted: boolean;
  readonly resetsAt: string;
  readonly environments: readonly CloudEnvironmentUsageItem[];
}

export const NEAR_LIMIT = 0.8;
export const LOCAL_FREE_COPY =
  "Local environments are free forever: Bots, terminals and Inbox on this computer don't count toward usage time.";

export function createLoadCounter() {
  let current = 0;
  return {
    next() {
      current += 1;
      return current;
    },
    isCurrent(id: number) {
      return id === current;
    },
  };
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function formatCloudHours(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hours = safe / 3600;
  if (hours === 0) return "0 hr";
  if (hours < 0.1) return "<0.1 hr";
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded} hr` : `${rounded.toFixed(1)} hr`;
}

export function formatResetTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso || "midnight";
  const hours = parsed.getHours();
  const minutes = String(parsed.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function formatCloudStateLabel(
  state: CloudEnvironmentUsageItem["state"],
  locked: boolean,
): string {
  if (locked) return "Paused";
  switch (state) {
    case "running":
      return "Running";
    case "waking":
      return "Waking";
    default:
      return "Hibernated";
  }
}

export function parseCloudUsageJson(raw: string): CloudUsageSummaryData {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const envs = Array.isArray(parsed["environments"])
    ? (parsed["environments"] as readonly Record<string, unknown>[]).map((env) => ({
        environmentId: asString(env["environmentId"]),
        name: asString(env["name"], "Cloud computer"),
        state:
          env["state"] === "running"
            ? ("running" as const)
            : env["state"] === "waking"
              ? ("waking" as const)
              : ("hibernated" as const),
        activeBackupKey: typeof env["activeBackupKey"] === "string" ? env["activeBackupKey"] : null,
        updatedAt: Number(env["updatedAt"] ?? 0),
      }))
    : [];
  return {
    accountId: asString(parsed["accountId"]),
    day: asString(parsed["day"]),
    plan: asString(parsed["plan"], "free"),
    limitSeconds: Number(parsed["limitSeconds"] ?? 0),
    usedSeconds: Number(parsed["usedSeconds"] ?? 0),
    remainingSeconds: Number(parsed["remainingSeconds"] ?? 0),
    usageRatio: Number(parsed["usageRatio"] ?? 0),
    warning80: Boolean(parsed["warning80"]),
    exhausted: Boolean(parsed["exhausted"]),
    resetsAt: asString(parsed["resetsAt"]),
    environments: envs,
  };
}
