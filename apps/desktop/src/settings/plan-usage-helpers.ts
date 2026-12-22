import { isJsonRecord } from "../platform/json-record.ts";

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

export function formatPlanName(plan: string): string {
  return plan === "max" ? "Max" : plan === "pro" ? "Pro" : "Free";
}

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

/** Hours to one decimal, without the unit. */
export function formatCloudHours(seconds: number): string {
  const hours = Math.max(0, seconds) / 3600;
  if (hours > 0 && hours < 0.1) return "<0.1";
  return String(Math.round(hours * 10) / 10);
}

export function formatResetTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "midnight";
  return parsed.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function parseCloudUsageJson(raw: string): CloudUsageSummaryData {
  const parsed: unknown = JSON.parse(raw);
  const root = isJsonRecord(parsed) ? parsed : {};
  const envs = Array.isArray(root["environments"])
    ? root["environments"].filter(isJsonRecord).map((env) => ({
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
    accountId: asString(root["accountId"]),
    day: asString(root["day"]),
    plan: asString(root["plan"], "free"),
    limitSeconds: Number(root["limitSeconds"] ?? 0),
    usedSeconds: Number(root["usedSeconds"] ?? 0),
    remainingSeconds: Number(root["remainingSeconds"] ?? 0),
    usageRatio: Number(root["usageRatio"] ?? 0),
    warning80: Boolean(root["warning80"]),
    exhausted: Boolean(root["exhausted"]),
    resetsAt: asString(root["resetsAt"]),
    environments: envs,
  };
}
