import { readWebHandoff } from "@sigo/accounts/contract";
import { queryOptions, skipToken, useQuery, type QueryClient } from "@tanstack/react-query";
import { redirect, type ParsedLocation } from "@tanstack/react-router";
import { z } from "zod";

import {
  AccountSessionExpired,
  readAccountEnvironments,
  readAccountSession,
  readDeviceReview,
  redeemHandoff,
} from "./account-api.ts";
import { selectedService } from "./service-choice.ts";

// Route data and auth guards for account routes: session and "My computers" are prefetched by route loaders and read from the same cache via useSuspenseQuery.
// Unauthenticated visits to protected routes redirect to /login with the original URL; third-party sign-in always lands on the service's configured Web home
// (the service does not accept a redirect target), so the return path is saved to tab sessionStorage on sign-in click and restored by the guard after handoff.

/** One-time banner at the top of the sign-in page (passed via history state to `/login`): third-party sign-in failed, or the account was just deleted. */
export type AccountNotice = "sign-in-failed" | "account-deleted";

/** History state is external input (read back by the browser after refresh); accept only these two values. */
export function readAccountNotice(value: unknown): AccountNotice | undefined {
  return value === "sign-in-failed" || value === "account-deleted" ? value : undefined;
}

/**
 * Account session: read once and keep cached permanently without expiration or GC. The workbench has no active subscriber for the session,
 * so with the default 5-minute gcTime, subsequent route guards would block on re-fetching the session, and a single fetch failure would
 * replace the whole page with an error state (unmounting the sidebar, Inbox, and terminal streams).
 * All session changes have explicit triggers: cleared on sign-out, account deletion, or service check failure; invalidated/removed on handoff or error retry.
 */
export function accountSessionQuery(service: URL) {
  return queryOptions({
    queryKey: ["account", service.origin],
    queryFn: ({ signal }) => readAccountSession(service, signal),
    retry: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

/** Browser account session for workbench chrome; skipped when `service` is undefined (local-only or Desktop host). */
export function useBrowserAccountSession(service: URL | undefined) {
  const options = service ? accountSessionQuery(service) : undefined;
  return useQuery({
    queryKey: options?.queryKey ?? ["account", "none"],
    queryFn: options?.queryFn ?? skipToken,
    retry: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

/** Status refresh interval: Companion heartbeats report latency every 10 seconds. */
const STATUS_REFRESH_MS = 10_000;

/** Account computer quota and linked environments ("My computers"). */
export function accountEnvironmentsQuery(service: URL) {
  return queryOptions({
    queryKey: ["account-environments", service.origin],
    queryFn: ({ signal }) => readAccountEnvironments(service, signal),
    retry: false,
    refetchInterval: STATUS_REFRESH_MS,
  });
}

/**
 * Current status of a `sigo login` device code; null when expired or invalid (React Query rejects undefined as query data).
 * Reading claims the device code; fetched once without refetching on window focus.
 */
export function deviceReviewQuery(service: URL, userCode: string) {
  return queryOptions({
    queryKey: ["device-review", service.origin, userCode],
    queryFn: async ({ signal }) => (await readDeviceReview(service, userCode, signal)) ?? null,
    retry: false,
    staleTime: Infinity,
  });
}

/**
 * In-app path (`/`-prefixed path + search): must not be a protocol-relative URL like `//host` or `/\host`, and must not loop back to `/login`.
 * Values from the URL bar and sessionStorage are external inputs and must pass this schema before redirecting.
 */
export const returnPathSchema = z
  .string()
  .max(2048)
  .regex(/^\/(?![/\\])[^\s\\]*$/)
  .refine((path) => !/^\/login(?:[/?#]|$)/.test(path));

const RETURN_KEY = "sigo-sign-in-return:";

/** Record the post-sign-in return path when clicking a sign-in button; falls back to "My computers" if storage is unavailable. */
export function saveReturnPath(service: URL, path: string | undefined) {
  try {
    if (path) sessionStorage.setItem(RETURN_KEY + service.origin, path);
    else sessionStorage.removeItem(RETURN_KEY + service.origin);
  } catch {
    // Storage disabled: sign-in still succeeds, just falls back to "My computers".
  }
}

/**
 * Valid post-sign-in return target: an in-app path pointing to the same service (omitted `service` defaults to the official service).
 * Signing in on service A must not allow `redirect` to jump to a page on service B; returns undefined if invalid so callers fall back to "My computers".
 */
export function returnPathFor(service: URL, path: unknown): string | undefined {
  const parsed = returnPathSchema.safeParse(path);
  if (!parsed.success) return undefined;
  const target = new URL(parsed.data, "http://app.invalid").searchParams.get("service");
  const targetService = selectedService(target === null ? {} : { service: target });
  return targetService?.origin === service.origin ? parsed.data : undefined;
}

/** Take from storage at most once per handoff (keyed by URL hash); guard re-runs or concurrent calls get the same path instead of seeing empty on the second read. */
const takenReturnPaths = new Map<string, string | undefined>();

/** Read and remove the path saved before sign-in; returns undefined if missing or invalid. */
function takeReturnPath(service: URL, handoffKey: string): string | undefined {
  const key = RETURN_KEY + service.origin;
  const cacheKey = `${service.origin}${handoffKey}`;
  if (takenReturnPaths.has(cacheKey)) return takenReturnPaths.get(cacheKey);
  let saved: string | null = null;
  try {
    saved = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
  } catch {
    // Storage unavailable: return to "My computers" after sign-in.
  }
  const path = returnPathFor(service, saved);
  takenReturnPaths.set(cacheKey, path);
  return path;
}

/** Original path: a home URL with only `service` does not need to be carried back (sign-in lands there by default). */
function returnPathOf(location: ParsedLocation): string | undefined {
  const path = location.pathname + location.searchStr;
  if (location.pathname === "/" && Object.keys(location.search).every((key) => key === "service"))
    return undefined;
  const parsed = returnPathSchema.safeParse(path);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Auth guard (protected route `beforeLoad`):
 * - When the URL hash carries a sign-in handoff result, redeem it first, then return to the saved pre-sign-in path (keeping the one-time token out of the URL), or go to `/login` with a notice on failure;
 * - When unauthenticated, redirect to `/login` with `redirect` set to the original path.
 * Does not block when no service is available; the page prompts the user to open a service link.
 */
export async function requireAccount({
  queryClient,
  service,
  location,
}: {
  queryClient: QueryClient;
  service: URL | undefined;
  location: ParsedLocation;
}): Promise<void> {
  if (!service) return;
  const session = accountSessionQuery(service);
  const handoff = readWebHandoff(location.hash);
  if (handoff) {
    const failed = await redeemHandoff(service, handoff);
    const back = takeReturnPath(service, location.hash);
    if (failed)
      throw redirect({
        to: "/login",
        search: { redirect: back },
        state: { accountNotice: "sign-in-failed" },
        replace: true,
      });
    queryClient.removeQueries({ queryKey: session.queryKey });
    throw back
      ? redirect({ href: back, replace: true })
      : redirect({ to: "/", search: {}, replace: true });
  }
  if (!(await queryClient.ensureQueryData(session))) throw toSignIn(location);
}

function toSignIn(location: ParsedLocation) {
  return redirect({ to: "/login", search: { redirect: returnPathOf(location) }, replace: true });
}

/**
 * Wrapper for account route loaders: when the service reports an expired session (AccountSessionExpired, local token already cleared),
 * also clear the cached session and redirect to `/login` so the guard does not trust the stale session; rethrow other errors for the error boundary.
 */
export async function withAccountSession<T>(
  {
    queryClient,
    service,
    location,
  }: { queryClient: QueryClient; service: URL; location: ParsedLocation },
  load: () => Promise<T>,
): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof AccountSessionExpired)) throw error;
    queryClient.setQueryData(accountSessionQuery(service).queryKey, null);
    throw toSignIn(location);
  }
}
