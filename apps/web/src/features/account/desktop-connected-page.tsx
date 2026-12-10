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
import {
  getRouteApi,
  Link,
  redirect,
  useNavigate,
  type ParsedLocation,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { z } from "zod";

import { Button, buttonVariants, cn } from "../../ui/index.ts";
import { redeemHandoff } from "./account-api.ts";
import { AccountAvatar, Brand } from "./account-chrome.tsx";
import { accountSessionQuery } from "./account-session.ts";
import { MissingService } from "./account-states.tsx";
import { clearHistoryStateKey, openDesktopDeepLink, takeHashFragment } from "./page-location.ts";
import { isOfficial, selectedService } from "./service-choice.ts";

// Connected to Sigo landing page (WebDesktopConnected board, route `/desktop/connected`, decision 0101).
// Entry paths:
// 1. OAuth redirect from Service (`/desktop/connected?service=...#token=...&handoff=...[&provider=...]`, or `#error=...`).
// 2. In-app navigation from `/login` "Continue as" (`history.state.desktopConnected = { token, provider? }`, no Web one-time token).
// 3. Reload after landing (no fragment/state): stays signed in on `success` if the Web Account session is active, otherwise redirects to `/login`.

const DOWNLOAD_SIGO_URL = "https://github.com/sigoai/sigo/releases/latest";
const DESKTOP_OPEN_URL = `${DESKTOP_PROTOCOL}:/`;
// oxlint-disable-next-line sigo/blue-in-progress-only -- WebDesktopConnected board uses amber status-active-dim token for the webFailed warning notice (decision 0101)
const WEB_FAILED_BG = "bg-status-active-dim";
const WEB_FAILED_NOTICE_CLASS = `flex items-start gap-2.5 self-stretch rounded-card ${WEB_FAILED_BG} px-3.5 py-3 text-left`;
// oxlint-disable-next-line sigo/blue-in-progress-only -- WebDesktopConnected board uses amber status-active token for the webFailed warning icon (decision 0101)
const WEB_FAILED_ICON_CLASS = "mt-px flex-none text-status-active";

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
      readonly autoOpen: boolean;
    }
  | {
      readonly kind: "webFailed";
      readonly deepLink: string;
      readonly autoOpen: boolean;
    }
  | {
      readonly kind: "oauthFailed";
      readonly error: string;
      readonly deepLink: string;
      readonly autoOpen: boolean;
    }
  | { readonly kind: "missingService" };

/** Cache per router history entry so loader re-runs in the same page load do not lose the stripped fragment/state. */
const entryOutcomes = new Map<string, Promise<DesktopConnectedOutcome>>();

/** Track deep links already auto-triggered in this page load so StrictMode remounts fire at most once. */
const autoTriggeredLinks = new Set<string>();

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
  webHandoff,
  webHandoffFailed,
}: {
  queryClient: QueryClient;
  service: URL;
  deepLink: string;
  webHandoff?: string | undefined;
  webHandoffFailed?: true | undefined;
}): Promise<DesktopConnectedOutcome> {
  if (webHandoffFailed) {
    return { kind: "webFailed", deepLink, autoOpen: true };
  }
  if (webHandoff) {
    let failed: boolean;
    try {
      failed = await redeemHandoff(service, { kind: "token", token: webHandoff });
    } catch {
      failed = true;
    }
    if (failed) {
      return { kind: "webFailed", deepLink, autoOpen: true };
    }
    await resetServiceAccountQueries(queryClient, service.origin);
  }
  const session = await readSessionSafely(queryClient, service);
  if (!session) {
    return { kind: "webFailed", deepLink, autoOpen: true };
  }
  return { kind: "success", account: session.user, deepLink, autoOpen: true };
}

/**
 * Route loader helper for `/desktop/connected`: immediately strips credentials from the URL hash and `history.state`,
 * redeems any Web one-time handoff token, and resolves the exact UI state before the component mounts.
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
  if (!service) return { kind: "missingService" };

  const entryKey = `${service.origin}:${historyEntryKey(location)}`;
  const cached = entryOutcomes.get(entryKey);
  if (cached) return cached;

  // Read and immediately strip credentials from the address bar and browser history state.
  const rawHash = takeHashFragment() || location.hash;
  const navState = readDesktopConnectedNavigationState(location.state.desktopConnected);
  if (location.state.desktopConnected !== undefined) {
    clearHistoryStateKey("desktopConnected");
  }

  const hashHandoff = readDesktopConnectedHandoff(rawHash);
  if (hashHandoff) {
    const pending: Promise<DesktopConnectedOutcome> =
      hashHandoff.kind === "error"
        ? Promise.resolve({
            kind: "oauthFailed",
            error: hashHandoff.error,
            deepLink: hashHandoff.deepLink,
            autoOpen: true,
          })
        : resolveCodeOutcome({
            queryClient,
            service,
            deepLink: hashHandoff.deepLink,
            webHandoff: hashHandoff.webHandoff,
            webHandoffFailed: hashHandoff.webHandoffFailed,
          });
    entryOutcomes.set(entryKey, pending);
    return pending;
  }

  if (navState) {
    const deepLink = buildDesktopCallbackUrl(navState.token, navState.provider);
    const pending = resolveCodeOutcome({ queryClient, service, deepLink });
    entryOutcomes.set(entryKey, pending);
    return pending;
  }

  // Reload or direct visit without incoming handoff credentials: stay signed in if the browser already has a Web Account session.
  const session = await readSessionSafely(queryClient, service);
  if (session) {
    return {
      kind: "success",
      account: session.user,
      deepLink: DESKTOP_OPEN_URL,
      autoOpen: false,
    };
  }
  throw redirect({ to: "/login", replace: true });
}

function CheckIcon({ size }: { size: 11 | 22 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={size === 11 ? "0 0 16 16" : "0 0 24 24"}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={size === 11 ? "M3.5 8.5l3 3 6-7" : "M5 12.5l4.5 4.5L19 7.5"} />
    </svg>
  );
}

function InfoCircleIcon({ className }: { className?: string }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 5v3.5M8 11v.1" />
    </svg>
  );
}

function AlertCircleIcon({ size, className }: { size: 16 | 22; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={size === 22 ? "0 0 24 24" : "0 0 16 16"}
      fill="none"
      stroke="currentColor"
      strokeWidth={size === 22 ? "2" : "1.5"}
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      {size === 22 ? (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5v5.5M12 16.2v.1" />
        </>
      ) : (
        <>
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 5v3.5M8 11v.1" />
        </>
      )}
    </svg>
  );
}

function OpenSigoActions({ deepLink }: { deepLink: string }) {
  return (
    <div className="flex flex-col gap-3 self-stretch">
      <a
        href={deepLink}
        className={cn(
          buttonVariants({ variant: "accent", size: "large" }),
          "text-body-lg font-semibold no-underline",
        )}
      >
        Open Sigo
      </a>
      <p className="m-0 text-body text-fg-muted">
        Didn&apos;t open?{" "}
        <a
          href={DOWNLOAD_SIGO_URL}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-accent no-underline hover:underline"
        >
          Download Sigo
        </a>
      </p>
    </div>
  );
}

const route = getRouteApi("/desktop/connected");

/** Page for `/desktop/connected` (WebDesktopConnected board, decision 0101). */
export function DesktopConnectedPage() {
  const search = route.useSearch();
  const outcome = route.useLoaderData();
  const navigate = useNavigate();
  const service = selectedService(search);

  useEffect(() => {
    if (outcome.kind === "missingService" || !outcome.autoOpen) return;
    if (autoTriggeredLinks.has(outcome.deepLink)) return;
    autoTriggeredLinks.add(outcome.deepLink);
    openDesktopDeepLink(outcome.deepLink);
  }, [outcome]);

  if (!service || outcome.kind === "missingService") return <MissingService />;

  const heading = outcome.kind === "oauthFailed" ? "Sign-in did not complete" : "Connected to Sigo";

  return (
    <div className="flex min-h-dvh flex-col bg-surface-ground font-sans text-body text-fg antialiased">
      <header data-layout="plain">
        <Brand />
        <span className="flex-1" />
        {outcome.kind === "success" && (
          <Link
            to="/"
            className="flex items-center gap-2 text-body-sm font-normal text-fg-muted no-underline hover:text-fg"
          >
            <AccountAvatar name={outcome.account.name} image={outcome.account.image} size="sm" />
            <span>{outcome.account.name}</span>
          </Link>
        )}
      </header>

      <main className="mx-0 flex w-full max-w-none flex-1 items-start justify-center px-4 pt-22 pb-12">
        <section
          aria-label={heading}
          className="ring-hairline box-border flex w-full max-w-100 flex-col items-center gap-6 rounded-panel bg-surface-card px-7 pt-8 pb-7 text-center shadow-rest ring-line-hair"
        >
          {outcome.kind === "success" && (
            <>
              <div className="flex flex-col items-center gap-3.5">
                <span className="relative inline-grid size-13 place-items-center">
                  <AccountAvatar
                    name={outcome.account.name}
                    image={outcome.account.image}
                    size="xl"
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -right-0.5 -bottom-0.5 grid size-5 place-items-center rounded-capsule bg-status-done text-fg-on-primary ring-2 ring-surface-card"
                  >
                    <CheckIcon size={11} />
                  </span>
                </span>
                <div className="flex flex-col gap-1.5">
                  <h1 className="m-0 text-headline font-semibold tracking-[-0.01em] text-fg">
                    Connected to Sigo
                  </h1>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-body-lg font-semibold text-fg">
                      {outcome.account.name}
                    </span>
                    <span className="text-body text-fg-muted">{outcome.account.email}</span>
                  </div>
                </div>
              </div>

              <OpenSigoActions deepLink={outcome.deepLink} />

              <p className="m-0 self-stretch border-t border-line-hair pt-4 text-body-sm text-fg-subtle">
                You can close this tab.
              </p>
            </>
          )}

          {outcome.kind === "webFailed" && (
            <>
              <div className="flex flex-col items-center gap-3.5">
                <span
                  aria-hidden="true"
                  className="grid size-12 place-items-center rounded-capsule bg-status-done-dim text-status-done"
                >
                  <CheckIcon size={22} />
                </span>
                <div className="flex flex-col gap-1.5">
                  <h1 className="m-0 text-headline font-semibold tracking-[-0.01em] text-fg">
                    Connected to Sigo
                  </h1>
                  <p className="m-0 text-body-lg text-fg-muted">Sigo Desktop is ready to open.</p>
                </div>
              </div>

              <div role="status" className={WEB_FAILED_NOTICE_CLASS}>
                <InfoCircleIcon className={WEB_FAILED_ICON_CLASS} />
                <p className="m-0 text-body-sm text-fg">
                  Browser sign-in did not complete. Your desktop app can still finish signing in,
                  and you can sign in to Sigo on the web later.
                </p>
              </div>

              <OpenSigoActions deepLink={outcome.deepLink} />

              <p className="m-0 self-stretch border-t border-line-hair pt-4 text-body-sm text-fg-subtle">
                You can close this tab after Sigo opens.
              </p>
            </>
          )}

          {outcome.kind === "oauthFailed" && (
            <>
              <div className="flex flex-col items-center gap-3.5">
                <span
                  aria-hidden="true"
                  className="grid size-12 place-items-center rounded-capsule bg-status-attention-dim text-danger"
                >
                  <AlertCircleIcon size={22} />
                </span>
                <div className="flex flex-col gap-1.5">
                  <h1 className="m-0 text-headline font-semibold tracking-[-0.01em] text-fg">
                    Sign-in did not complete
                  </h1>
                  <p className="m-0 text-body-lg text-fg-muted">Sigo Desktop was not signed in.</p>
                </div>
              </div>

              <div
                role="alert"
                className="flex items-start gap-2.5 self-stretch rounded-card bg-status-attention-dim px-3.5 py-3 text-left"
              >
                <AlertCircleIcon size={16} className="mt-px flex-none text-danger" />
                <p className="m-0 text-body-sm text-fg">
                  Authorization was canceled or could not be verified. Sigo Desktop was notified so
                  it stopped waiting.
                </p>
              </div>

              <div className="flex flex-col gap-3 self-stretch">
                <Button
                  type="button"
                  variant="accent"
                  size="large"
                  className="text-body-lg font-semibold"
                  onClick={() => void navigate({ to: "/login" })}
                >
                  Try again
                </Button>
              </div>

              <p className="m-0 self-stretch border-t border-line-hair pt-4 text-body-sm text-fg-subtle">
                You can also start again from Sigo Desktop.
              </p>
            </>
          )}
        </section>
      </main>

      <footer className="flex justify-center gap-1.5 p-5 text-body-sm text-fg-subtle">
        Server · {isOfficial(service) ? "Official" : service.host}
      </footer>
    </div>
  );
}
