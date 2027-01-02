import { readWebHandoff, signInConflictSchema } from "@sigo/accounts/contract";
import {
  accountEnvironmentsQueryOptions,
  accountSessionQueryOptions,
  clearServiceAccountQueries,
  deviceReviewQueryOptions,
  resetServiceAccountQueries,
} from "@sigo/accounts/headless";
import { buildPageAddress } from "@sigo/commands";
import { clearSessionInviteLinkSecrets } from "@sigo/workspaces/headless";
import { isCancelledError, useQuery, type QueryClient } from "@tanstack/react-query";
import { defaultParseSearch, redirect, type ParsedLocation } from "@tanstack/react-router";
import { z } from "zod";

import type { DesktopHost } from "../desktop-host/desktop-host.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import {
  AccountSessionExpired,
  readAccountEnvironments,
  readAccountSession,
  readDeviceReview,
  redeemHandoff,
} from "./account-api.ts";
import { clearLark, completeLarkLink, larkAddressFlow, saveLarkResult } from "./lark-login.ts";
import { selectedService, officialService } from "./service-choice.ts";

// Route data and auth guards for account routes: session and the computer list are prefetched by route loaders and read from the same cache via useSuspenseQuery.
// Unauthenticated visits to protected routes redirect to /login with the original URL; third-party sign-in always lands on the service's configured Web home
// (the service does not accept a redirect target), so the return path is saved to tab sessionStorage on sign-in click and restored by the guard after handoff.

const accountNoticeSchema = z.union([
  z.enum(["sign-in-failed", "account-deleted"]),
  z.object({ kind: z.literal("account-exists"), conflict: signInConflictSchema }),
  z.object({
    kind: z.literal("signed-out"),
    /** Computers that still list this browser: out of reach, or too old to let a device remove itself. */
    unreached: z.array(z.string()).min(1),
  }),
]);

/** One-time banner at the top of the sign-in page (passed via history state to `/login`). */
export type AccountNotice = z.infer<typeof accountNoticeSchema>;

/** History state is external input (read back by the browser after refresh). */
export function readAccountNotice(value: unknown): AccountNotice | undefined {
  return accountNoticeSchema.safeParse(value).data;
}

/** History state for `/login` after signing out; empty when every computer was told. */
export function signedOutState(unreached: readonly string[]): { accountNotice?: AccountNotice } {
  if (unreached.length === 0) return {};
  return { accountNotice: { kind: "signed-out", unreached: [...unreached] } };
}

/** True for a computer out of reach, and for one whose Sigo is too old to let a device remove itself. */
export function unreachedComputersMessage(unreached: readonly string[]): string {
  return `Signed out. This browser can no longer connect to ${unreached.join(", ")}, but it stays in the device list there until you remove it.`;
}

/** The about: origin keys belong only to disabled observers. */
const INERT_SERVICE = new URL("about:blank");

export function accountSessionQuery(service: URL, desktopHost?: DesktopHost) {
  return accountSessionQueryOptions(service.origin, (signal) =>
    readAccountSession(service, signal, desktopHost),
  );
}

export function useBrowserAccountSession(service: URL | undefined) {
  const desktopHost = useDesktopHost();
  return useQuery({
    ...accountSessionQuery(service ?? INERT_SERVICE, desktopHost),
    enabled: service !== undefined,
  });
}

export function accountEnvironmentsQuery(service: URL, desktopHost?: DesktopHost) {
  return accountEnvironmentsQueryOptions(service.origin, (signal) =>
    readAccountEnvironments(service, signal, desktopHost),
  );
}

export function useBrowserAccountEnvironments(service: URL | undefined) {
  const desktopHost = useDesktopHost();
  return useQuery({
    ...accountEnvironmentsQuery(service ?? INERT_SERVICE, desktopHost),
    enabled: service !== undefined,
  });
}

export function deviceReviewQuery(service: URL, userCode: string) {
  return deviceReviewQueryOptions(service.origin, userCode, (signal) =>
    readDeviceReview(service, userCode, signal),
  );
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

const serviceSearchSchema = z.object({ service: z.string().optional().catch(undefined) });

const RETURN_KEY = "sigo-sign-in-return:";

/** Record the post-sign-in return path when clicking a sign-in button; returns to the root route if storage is unavailable. */
export function saveReturnPath(service: URL, path: string | undefined) {
  try {
    if (path) sessionStorage.setItem(RETURN_KEY + service.origin, path);
    else sessionStorage.removeItem(RETURN_KEY + service.origin);
  } catch {
    // Storage disabled: sign-in still succeeds, and the root route chooses the next page.
  }
}

/**
 * Valid post-sign-in return target: an in-app path pointing to the same service (omitted `service` defaults to the official service).
 * Signing in on service A must not allow `redirect` to jump to a page on service B; returns undefined if invalid so callers return to the root route.
 */
export function returnPathFor(service: URL, path: unknown): string | undefined {
  const parsed = returnPathSchema.safeParse(path);
  if (!parsed.success) return undefined;
  // The router reads search values as JSON where it can, so an address in quotes is a Service too.
  const search = defaultParseSearch(new URL(parsed.data, "http://app.invalid").search);
  const targetService = selectedService({ service: serviceSearchSchema.parse(search).service });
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
    // Storage unavailable: return to the root route after sign-in.
  }
  const path = returnPathFor(service, saved);
  takenReturnPaths.set(cacheKey, path);
  return path;
}

/** Original path: a home URL with only `service` does not need to be carried back (sign-in lands there by default). */
function returnPathOf(location: ParsedLocation): string | undefined {
  // Keep encoded separators, spaces and literal percent signs through the sign-in handoff.
  const path = location.href.split("#", 1)[0];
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
 * Does not block in Desktop either: what is on this computer shows without the Service, and each page of
 * the account waits for the session in its own place.
 */
export async function requireAccount({
  queryClient,
  service,
  location,
  desktopHost,
}: {
  queryClient: QueryClient;
  service: URL | undefined;
  location: ParsedLocation;
  desktopHost?: DesktopHost | undefined;
}): Promise<void> {
  if (!service) return;
  const session = accountSessionQuery(service, desktopHost);
  if (desktopHost) {
    void queryClient.prefetchQuery(session);
    return;
  }
  const savedPath = saveLarkResult(service, location.hash);
  const lark = returnPathFor(service, savedPath);
  if (savedPath && larkAddressFlow(service)) {
    throw resumeAddressLogin(service, lark);
  }
  if (lark) {
    saveReturnPath(service, undefined);
    throw redirect({ href: lark, replace: true });
  }
  const handoff = readWebHandoff(location.hash);
  if (handoff) {
    const token = await redeemHandoff(service, handoff);
    const back = takeReturnPath(service, location.hash);
    if (!token) {
      clearLark(service);
      throw redirect({
        to: "/login",
        search: { redirect: back },
        state: {
          accountNotice:
            handoff.kind === "error" && handoff.conflict
              ? { kind: "account-exists", conflict: handoff.conflict }
              : "sign-in-failed",
        },
        replace: true,
      });
    }
    const workspace = await completeLarkLink(service, location.hash, token);
    clearSessionInviteLinkSecrets(queryClient, service.origin);
    await resetServiceAccountQueries(queryClient, service.origin);
    // A sign-in link leads to its Workspace, also for someone who still has to ask for access there.
    if (workspace && (!back || back.startsWith("/lark/"))) {
      throw redirect({
        href: buildPageAddress(
          { kind: "workspaces", service: service.origin },
          officialService?.origin,
        ),
        state: { workspaceId: workspace },
        replace: true,
      });
    }
    if (larkAddressFlow(service)) {
      throw resumeAddressLogin(service, back);
    }
    throw back
      ? redirect({ href: back, replace: true })
      : redirect({ to: "/", search: {}, replace: true });
  }
  try {
    if (await queryClient.ensureQueryData(session)) return;
  } catch (error) {
    if (!isCancelledError(error) || queryClient.getQueryData(session.queryKey) !== null)
      throw error;
  }
  throw toSignIn(location);
}

function resumeAddressLogin(service: URL, path: string | undefined) {
  // A pending client request must recheck expiry before showing a choice or approval.
  // A sign-in link has a page of its own.
  if (path && /^\/(?:(?:desktop|cli)\/connected\?|lark\/)/.test(path))
    return redirect({ href: path, replace: true });
  return redirect({
    to: "/login",
    search: { service: service.origin, redirect: path },
    replace: true,
  });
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
  }: {
    queryClient: QueryClient;
    service: URL;
    location: ParsedLocation;
  },
  load: () => Promise<T>,
): Promise<T> {
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof AccountSessionExpired)) throw error;
    clearSessionInviteLinkSecrets(queryClient, service.origin);
    await clearServiceAccountQueries(queryClient, service.origin);
    throw toSignIn(location);
  }
}
