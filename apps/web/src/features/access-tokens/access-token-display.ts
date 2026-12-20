import type { PersonalAccessTokenSummary } from "@sigo/accounts/contract";

// Display labels for the Personal access tokens section (board DeskAccessTokens, decisions 0100 and 0159). Pure functions
// of the token metadata and the current time so the list, Gallery fixtures, and tests read the same copy.

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A token expiring within this window leads its second line with `Expires in N days` in status-attention (decision 0100). */
const EXPIRES_SOON_MS = 7 * DAY_MS;

export type TokenExpiry =
  | { readonly kind: "date"; readonly label: string }
  | { readonly kind: "none"; readonly label: string }
  | { readonly kind: "soon"; readonly label: string }
  | { readonly kind: "expired"; readonly label: string };

export interface TokenRowDisplay {
  /** Masked prefix, for example `sigo_pat_Ab3x…`; the full token is never available after creation. */
  readonly prefix: string;
  /** Creation date, shown in the row's tooltip (decision 0159). */
  readonly created: string;
  readonly used: string;
  readonly expiry: TokenExpiry;
}

type TokenTimes = Pick<
  PersonalAccessTokenSummary,
  "displayPrefix" | "createdAt" | "lastUsedAt" | "expiresAt"
>;

/** `Mar 9, 2027`. */
function fullDate(at: number): string {
  return new Date(at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** `Nov 12` within the current year, `Dec 1, 2025` otherwise. */
function shortDate(at: number, now: number): string {
  if (new Date(at).getFullYear() !== new Date(now).getFullYear()) return fullDate(at);
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function lastUsedLabel(lastUsedAt: number | null, now: number): string {
  if (lastUsedAt === null) return "Never used";
  const elapsed = Math.max(0, now - lastUsedAt);
  if (elapsed < MINUTE_MS) return "Last used just now";
  if (elapsed < HOUR_MS)
    return `Last used ${plural(Math.floor(elapsed / MINUTE_MS), "minute")} ago`;
  if (elapsed < DAY_MS) return `Last used ${plural(Math.floor(elapsed / HOUR_MS), "hour")} ago`;
  if (elapsed < 2 * DAY_MS) return "Last used yesterday";
  return `Last used ${shortDate(lastUsedAt, now)}`;
}

function tokenExpiry(expiresAt: number | null, now: number): TokenExpiry {
  // The list says "Never expires"; the expiry picker keeps the choice "No expiry" (decision 0159).
  if (expiresAt === null) return { kind: "none", label: "Never expires" };
  const remaining = expiresAt - now;
  if (remaining <= 0) return { kind: "expired", label: `Expired ${shortDate(expiresAt, now)}` };
  if (remaining <= EXPIRES_SOON_MS)
    return { kind: "soon", label: `Expires in ${plural(Math.ceil(remaining / DAY_MS), "day")}` };
  return { kind: "date", label: `Expires ${fullDate(expiresAt)}` };
}

/** Row labels for one listed token. */
export function tokenRowDisplay(token: TokenTimes, now: number): TokenRowDisplay {
  return {
    prefix: `${token.displayPrefix}…`,
    created: shortDate(token.createdAt, now),
    used: lastUsedLabel(token.lastUsedAt, now),
    expiry: tokenExpiry(token.expiresAt, now),
  };
}

/**
 * A token row's second line (decision 0159): last use, then expiry; a token close to expiry or expired leads with its
 * expiry instead, so what needs you comes first.
 */
export function tokenSecondLine({ used, expiry }: TokenRowDisplay): {
  readonly lead: string;
  readonly rest: string;
} {
  return expiry.kind === "soon" || expiry.kind === "expired"
    ? { lead: expiry.label, rest: used }
    : { lead: used, rest: expiry.label };
}

/** Whether a listed token has expired (its row offers Delete instead of Revoke). */
export function isTokenExpired(token: Pick<PersonalAccessTokenSummary, "expiresAt">, now: number) {
  return token.expiresAt !== null && token.expiresAt <= now;
}

/** Tokens counted toward the 50-token limit: every token that has not expired. */
export function activeTokenCount(
  tokens: readonly Pick<PersonalAccessTokenSummary, "expiresAt">[],
  now: number,
): number {
  return tokens.filter((token) => !isTokenExpired(token, now)).length;
}

/** Date line under the Expiration control in the create dialog: `Mar 9, 2027`. */
export function expiresOnLabel(days: number, now: number): string {
  return fullDate(now + days * DAY_MS);
}

/** Expiry phrase in the show-once dialog: `expires Mar 9, 2027` or `no expiry`. */
export function createdExpiryLabel(expiresAt: number | null): string {
  return expiresAt === null ? "no expiry" : `expires ${fullDate(expiresAt)}`;
}
