import { isJsonRecord } from "../platform/json-record.ts";

export interface PersonalAccessTokenSummaryData {
  readonly id: string;
  readonly name: string;
  readonly displayPrefix: string;
  readonly expiresAt: number | null;
  readonly lastUsedAt: number | null;
  readonly createdAt: number;
}

export interface CreatedPersonalAccessTokenData {
  readonly id: string;
  readonly name: string;
  readonly displayPrefix: string;
  readonly expiresAt: number | null;
  readonly createdAt: number;
  readonly token: string;
}

export type AccessTokensInlineView =
  | { readonly kind: "list" }
  | { readonly kind: "create"; readonly limitError?: boolean }
  | { readonly kind: "created"; readonly token: CreatedPersonalAccessTokenData }
  | { readonly kind: "revoke"; readonly token: PersonalAccessTokenSummaryData };

export const EXPIRY_OPTIONS: readonly { readonly label: string; readonly days: number | null }[] = [
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "1 year", days: 365 },
  { label: "No expiry", days: null },
];

export const DAY_MS = 24 * 60 * 60 * 1000;
export const PAT_LIMIT = 50;

export function currentEpochMs(): number {
  return Date.now();
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function formatShortDate(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function formatLastUsed(lastUsedAt: number | null, nowMs: number): string {
  if (lastUsedAt === null) return "Never used";
  const diffMs = Math.max(0, nowMs - lastUsedAt);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) return `Last used ${Math.max(1, mins)} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Last used ${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Last used yesterday";
  return `Last used ${formatShortDate(lastUsedAt)}`;
}

export function formatExpiryMeta(
  expiresAt: number | null,
  nowMs: number,
): { readonly label: string; readonly expired: boolean; readonly soon: boolean } {
  if (expiresAt === null) {
    return { label: "No expiry", expired: false, soon: false };
  }
  if (expiresAt <= nowMs) {
    return { label: `Expired ${formatShortDate(expiresAt)}`, expired: true, soon: false };
  }
  const remainingDays = Math.ceil((expiresAt - nowMs) / DAY_MS);
  if (remainingDays <= 7) {
    return {
      label: `Expires in ${remainingDays} ${remainingDays === 1 ? "day" : "days"}`,
      expired: false,
      soon: true,
    };
  }
  return { label: `Expires ${formatShortDate(expiresAt)}`, expired: false, soon: false };
}

export function parseTokenListJson(raw: string): readonly PersonalAccessTokenSummaryData[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isJsonRecord).map((obj) => ({
    id: asString(obj["id"]),
    name: asString(obj["name"]),
    displayPrefix: asString(obj["displayPrefix"]),
    expiresAt: typeof obj["expiresAt"] === "number" ? obj["expiresAt"] : null,
    lastUsedAt: typeof obj["lastUsedAt"] === "number" ? obj["lastUsedAt"] : null,
    createdAt: Number(obj["createdAt"] ?? 0),
  }));
}

export function parseCreatedTokenJson(raw: string): CreatedPersonalAccessTokenData {
  const parsed: unknown = JSON.parse(raw);
  const obj = isJsonRecord(parsed) ? parsed : {};
  return {
    id: asString(obj["id"]),
    name: asString(obj["name"]),
    displayPrefix: asString(obj["displayPrefix"]),
    expiresAt: typeof obj["expiresAt"] === "number" ? obj["expiresAt"] : null,
    createdAt: Number(obj["createdAt"] ?? 0),
    token: asString(obj["token"]),
  };
}
