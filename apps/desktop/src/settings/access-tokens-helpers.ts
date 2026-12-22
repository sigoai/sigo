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
  { label: "In 7 days", days: 7 },
  { label: "In 30 days", days: 30 },
  { label: "In 90 days", days: 90 },
  { label: "In a year", days: 365 },
  { label: "Never", days: null },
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

export interface TokenState {
  readonly word: string;
  readonly expired: boolean;
  readonly soon: boolean;
}

const day = (ms: number) => new Date(ms).toDateString();

/** One thing per token: that it ended or soon will, else when it was last used. */
export function describeToken(token: PersonalAccessTokenSummaryData, nowMs: number): TokenState {
  const { expiresAt, lastUsedAt } = token;
  const daysLeft = expiresAt === null ? Infinity : Math.ceil((expiresAt - nowMs) / DAY_MS);
  if (daysLeft <= 0) return { word: "Expired", expired: true, soon: false };
  if (daysLeft <= 7) {
    const word = `Expires in ${daysLeft} ${daysLeft === 1 ? "day" : "days"}`;
    return { word, expired: false, soon: true };
  }
  const word =
    lastUsedAt === null
      ? "Never used"
      : day(lastUsedAt) === day(nowMs)
        ? "Used today"
        : day(lastUsedAt) === day(nowMs - DAY_MS)
          ? "Used yesterday"
          : `Used ${formatShortDate(lastUsedAt)}`;
  return { word, expired: false, soon: false };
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
