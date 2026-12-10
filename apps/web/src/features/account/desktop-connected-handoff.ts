import {
  accountProviderSchema,
  buildDesktopCallbackUrl,
  DESKTOP_PROTOCOL,
  desktopConnectedTokenSchema,
  readDesktopConnectedHandoff,
  type AccountSession,
} from "@sigo/accounts/contract";
import { resetServiceAccountQueries } from "@sigo/accounts/headless";
import type { QueryClient } from "@tanstack/react-query";
import { redirect, type ParsedLocation } from "@tanstack/react-router";
import { z } from "zod";

import { redeemHandoff } from "./account-api.ts";
import { accountSessionQuery } from "./account-session.ts";
import { clearHistoryStateKey, takeHashFragment } from "./page-location.ts";

// Route loader and one-time handoff resolution for `/desktop/connected` (decision 0104):
// 1. OAuth redirect from Service (`/desktop/connected?service=...#token=...&handoff=...[&provider=...]`, or `#error=...`).
// 2. In-app navigation from `/login` "Continue as" (`history.state.desktopConnected = { token, provider? }`, no Web one-time token).
// 3. Reload after landing (no fragment/state): stays signed in on `success` if the Web Account session is active, otherwise redirects to `/login`.

const DESKTOP_OPEN_URL = `${DESKTOP_PROTOCOL}:/`;

const desktopConnectedNavigationStateSchema = z.object({
  token: desktopConnectedTokenSchema,
  provider: accountProviderSchema.optional(),
});

/** In-app navigation state passed to `/desktop/connected` by `/login` `Continue as` (no Web one-time token needed). */
export type DesktopConnectedNavigationState = z.infer<typeof desktopConnectedNavigationStateSchema>;

/** History state is external input; validate before trusting it. */
export function readDesktopConnectedNavigationState(
  value: unknown,
): DesktopConnectedNavigationState | undefined {
  const parsed = desktopConnectedNavigationStateSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

type SignedInAccount = NonNullable<AccountSession>["user"];

export type DesktopConnectedOutcome =
  | {
      readonly kind: "success";
      readonly account: SignedInAccount;
      readonly deepLink: string;
      readonly autoOpenKey?: string;
    }
  | {
      readonly kind: "webFailed";
      readonly deepLink: string;
      readonly autoOpenKey: string;
    }
  | {
      readonly kind: "oauthFailed";
      readonly error: string;
      readonly deepLink: string;
      readonly autoOpenKey: string;
    }
  | { readonly kind: "missingService" };

/** Single active history-entry cache so loader re-runs on the same entry keep the resolved outcome without retaining stale credentials across navigations. */
let activeEntry:
  | { readonly key: string; readonly outcome: Promise<DesktopConnectedOutcome> }
  | undefined;

/** Tracks the most recent router entry key whose deep link auto-triggered so StrictMode remounts fire at most once without storing credentials. */
let lastAutoOpenedEntryKey: string | undefined;

/** Returns true once per history entry key so auto-opening Desktop runs at most once even under StrictMode remounts. */
export function shouldAutoOpenDesktopLink(entryKey: string): boolean {
  if (lastAutoOpenedEntryKey === entryKey) return false;
  lastAutoOpenedEntryKey = entryKey;
  return true;
}

/** Evicts any cached handoff outcome when leaving `/desktop/connected` or resetting between tests. */
export function clearDesktopConnectedEntry(): void {
  activeEntry = undefined;
  lastAutoOpenedEntryKey = undefined;
}

function historyEntryKey(location: ParsedLocation): string {
  const key = location.state.__TSR_key ?? location.state.key;
  return typeof key === "string" && key.length > 0 ? key : "initial";
}

async function readSessionSafely(queryClient: QueryClient, service: URL): Promise<AccountSession> {
  try {
    return await queryClient.ensureQueryData(accountSessionQuery(service));
  } catch {
    // Session fetch failures must not block opening Sigo Desktop with an already-issued Desktop authorization code.
    return null;
  }
}

async function resolveCodeOutcome({
  queryClient,
  service,
  deepLink,
  autoOpenKey,
  webHandoff,
  webHandoffFailed,
}: {
  queryClient: QueryClient;
  service: URL;
  deepLink: string;
  autoOpenKey: string;
  webHandoff?: string | undefined;
  webHandoffFailed?: true | undefined;
}): Promise<DesktopConnectedOutcome> {
  if (webHandoffFailed) {
    return { kind: "webFailed", deepLink, autoOpenKey };
  }
  if (webHandoff) {
    let failed: boolean;
    try {
      failed = await redeemHandoff(service, { kind: "token", token: webHandoff });
    } catch {
      failed = true;
    }
    if (failed) {
      return { kind: "webFailed", deepLink, autoOpenKey };
    }
    await resetServiceAccountQueries(queryClient, service.origin);
  }
  const session = await readSessionSafely(queryClient, service);
  if (!session) {
    return { kind: "webFailed", deepLink, autoOpenKey };
  }
  return { kind: "success", account: session.user, deepLink, autoOpenKey };
}

/**
 * Route loader helper for `/desktop/connected`: immediately strips credentials from the URL hash and `history.state`
 * (even when `service` is missing or invalid), redeems any Web one-time handoff token, and resolves the exact UI state.
 */
export async function resolveDesktopConnectedRoute({
  queryClient,
  service,
  location,
}: {
  queryClient: QueryClient;
  service: URL | undefined;
  location: ParsedLocation;
}): Promise<DesktopConnectedOutcome> {
  // Always strip incoming credentials first so one-time tokens never remain in the address bar or browser history.
  const rawHash = takeHashFragment();
  if (location.state.desktopConnected !== undefined) {
    clearHistoryStateKey("desktopConnected");
  }

  if (!service) {
    activeEntry = undefined;
    return { kind: "missingService" };
  }

  const entryKey = `${service.origin}:${historyEntryKey(location)}`;
  if (activeEntry?.key === entryKey) return activeEntry.outcome;

  const hashHandoff = readDesktopConnectedHandoff(rawHash || location.hash);
  if (hashHandoff) {
    const pending: Promise<DesktopConnectedOutcome> =
      hashHandoff.kind === "error"
        ? Promise.resolve({
            kind: "oauthFailed",
            error: hashHandoff.error,
            deepLink: hashHandoff.deepLink,
            autoOpenKey: entryKey,
          })
        : resolveCodeOutcome({
            queryClient,
            service,
            deepLink: hashHandoff.deepLink,
            autoOpenKey: entryKey,
            webHandoff: hashHandoff.webHandoff,
            webHandoffFailed: hashHandoff.webHandoffFailed,
          });
    activeEntry = { key: entryKey, outcome: pending };
    return pending;
  }

  const navState = readDesktopConnectedNavigationState(location.state.desktopConnected);
  if (navState) {
    const deepLink = buildDesktopCallbackUrl(navState.token, navState.provider);
    const pending = resolveCodeOutcome({
      queryClient,
      service,
      deepLink,
      autoOpenKey: entryKey,
    });
    activeEntry = { key: entryKey, outcome: pending };
    return pending;
  }

  // Reload or direct visit without incoming handoff credentials: evict any prior cached entry and stay signed in if Web has an active session.
  activeEntry = undefined;
  const session = await readSessionSafely(queryClient, service);
  if (session) {
    return {
      kind: "success",
      account: session.user,
      deepLink: DESKTOP_OPEN_URL,
    };
  }
  throw redirect({ to: "/login", replace: true });
}
