import type { AccountProvider } from "@sigo/accounts/contract";
import { clearServiceAccountQueries } from "@sigo/accounts/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useLocation, useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { Alert, AlertDescription, Button, Skeleton } from "../../ui/index.ts";
import {
  AccountSessionExpired,
  authorizeDesktop,
  desktopSignInHref,
  probeService,
  signInHref,
} from "./account-api.ts";
import { AccountAvatar, Brand, LaptopIcon, LockIcon } from "./account-chrome.tsx";
import {
  readAccountNotice,
  saveReturnPath,
  useBrowserAccountSession,
  type AccountNotice,
} from "./account-session.ts";
import { MissingService } from "./account-states.tsx";
import { AppleMark, GitHubMark, GoogleMark } from "./brand-icons.tsx";
import { saveLastUsedProvider, useLastUsedProvider } from "./last-used-provider.ts";
import { leaveApp } from "./page-location.ts";
import { selectedService } from "./service-choice.ts";
import { ServiceFooter, serviceProblemMessage } from "./service-switch.tsx";

// Sign-in page (WebPair board, route `/login`). After sign-in, returns to `returnPath` (original path from the guard) or falls back to "My computers".

export const PROVIDERS = {
  github: { label: "Continue with GitHub", icon: <GitHubMark />, variant: "accent" },
  google: { label: "Continue with Google", icon: <GoogleMark />, variant: "secondary" },
  // Offered on Web when the service has Apple configured.
  apple: { label: "Continue with Apple", icon: <AppleMark />, variant: "secondary" },
} as const satisfies Record<
  AccountProvider,
  { label: string; icon: ReactNode; variant: "accent" | "secondary" }
>;

type DesktopSignInParams = (
  | { readonly state: string; readonly codeChallenge: string }
  | { readonly requestId: string; readonly approve: (accountId: string) => Promise<void> }
) & { readonly computer?: string | undefined };

function signInCopy(
  desktopSignIn: DesktopSignInParams | undefined,
  isDesktopContinue: boolean,
): { heading: string; subtitle: string; secondNote: string } {
  if (!desktopSignIn) {
    return {
      heading: "Sign in to Sigo",
      subtitle:
        "After signing in, you can see every computer on your account and open a terminal to keep working.",
      secondNote: "No computer yet? Install Sigo on a computer and sign in with the same account.",
    };
  }
  const heading = desktopSignIn.computer
    ? `Sign in to Sigo Desktop on ${desktopSignIn.computer}`
    : "Sign in to Sigo Desktop";
  if (isDesktopContinue) {
    return {
      heading,
      subtitle:
        "You are already signed in to Sigo in this browser. Confirm to connect this computer.",
      secondNote: desktopSignIn.computer
        ? `Confirming here signs in only Sigo Desktop on ${desktopSignIn.computer}. Desktop and browser keep separate account sessions.`
        : "Confirming here signs in only Sigo Desktop. Desktop and browser keep separate account sessions.",
    };
  }
  return {
    heading,
    subtitle:
      "requestId" in desktopSignIn
        ? "Choose an account to continue. You can confirm the sign-in after signing in here."
        : "Sign in once to connect this computer and keep your account signed in on this browser.",
    secondNote:
      "Desktop and browser keep separate account sessions; signing out of one leaves the other signed in.",
  };
}

export function SignInPage({
  service,
  notice,
  returnPath,
  desktopSignIn,
}: {
  service: URL;
  notice: AccountNotice | undefined;
  returnPath: string | undefined;
  desktopSignIn: DesktopSignInParams | undefined;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [useAnotherAccount, setUseAnotherAccount] = useState(false);
  const [continueError, setContinueError] = useState<"expired" | "failed" | undefined>(undefined);

  const metadata = useQuery({
    queryKey: ["service-metadata", service.origin],
    queryFn: ({ signal }) => probeService(service, signal),
    retry: false,
  });
  const sessionQuery = useBrowserAccountSession(desktopSignIn ? service : undefined);

  // Security invariant (decision 0104): Desktop authorization is only minted in response to an explicit click on Continue as.
  const authorize = useMutation({
    mutationFn: async (): Promise<string | undefined> => {
      if (!desktopSignIn) throw new Error("Missing desktop sign-in parameters.");
      if ("requestId" in desktopSignIn) {
        if (!signedInSession) throw new AccountSessionExpired("Account session required.");
        await desktopSignIn.approve(signedInSession.user.id);
        return undefined;
      }
      return authorizeDesktop(service, desktopSignIn.state, desktopSignIn.codeChallenge);
    },
    onMutate: () => {
      setContinueError(undefined);
    },
    onSuccess: async (token) => {
      if (!token) return;
      await navigate({
        to: "/desktop/connected",
        state: { desktopConnected: { token } },
        replace: true,
      });
    },
    onError: async (error) => {
      if (error instanceof AccountSessionExpired) {
        await clearServiceAccountQueries(queryClient, service.origin);
        setContinueError("expired");
        setUseAnotherAccount(true);
        return;
      }
      setContinueError("failed");
      setUseAnotherAccount(true);
    },
  });

  const probe = metadata.data;
  const signedInSession = desktopSignIn && !useAnotherAccount ? sessionQuery.data : null;
  const checkingDesktopSession =
    desktopSignIn !== undefined && !useAnotherAccount && sessionQuery.isPending;
  const isDesktopContinue = Boolean(signedInSession);
  const { heading, subtitle, secondNote } = signInCopy(desktopSignIn, isDesktopContinue);
  const lastUsedProvider = useLastUsedProvider(service);
  const availableProviders = probe?.ok
    ? desktopSignIn && "state" in desktopSignIn
      ? (() => {
          const desktopOnly = probe.metadata.providers.filter((provider) => provider !== "apple");
          return desktopOnly.length > 0 ? desktopOnly : probe.metadata.providers;
        })()
      : probe.metadata.providers
    : [];
  return (
    <div className="flex min-h-dvh flex-col bg-surface-ground font-sans text-body text-fg antialiased">
      <header data-layout="plain">
        <Brand />
      </header>
      <main className="mx-0 flex w-full max-w-none flex-1 items-start justify-center px-4 pt-22 pb-12">
        <div className="ring-hairline box-border flex w-full max-w-100 flex-col gap-7 rounded-panel bg-surface-card px-7 pt-8 pb-7 shadow-rest ring-line-hair">
          <div className="flex flex-col gap-2 text-center">
            <h1 className="m-0 text-headline font-semibold tracking-[-0.01em] text-fg">
              {heading}
            </h1>
            <p className="m-0 text-body-lg text-fg-muted">{subtitle}</p>
          </div>
          {notice === "account-deleted" && (
            <Alert role="status">
              <AlertDescription>
                Account deleted. Trusted devices on your computers can still access them; you can
                revoke them on each computer.
              </AlertDescription>
            </Alert>
          )}
          {notice === "sign-in-failed" && (
            <Alert variant="destructive">
              <AlertDescription>Sign-in did not complete. Please try again.</AlertDescription>
            </Alert>
          )}
          {continueError === "expired" && (
            <Alert role="status">
              <AlertDescription>
                Your browser session expired. Sign in again to continue.
              </AlertDescription>
            </Alert>
          )}
          {continueError === "failed" && (
            <Alert variant="destructive">
              <AlertDescription>
                Could not authorize Sigo Desktop with your current browser session. Sign in below to
                continue.
              </AlertDescription>
            </Alert>
          )}
          {probe && !probe.ok && (
            <Alert variant="destructive">
              <AlertDescription>{serviceProblemMessage(probe, service)}</AlertDescription>
            </Alert>
          )}
          {checkingDesktopSession ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full rounded-capsule" />
            </div>
          ) : signedInSession ? (
            <div className="flex flex-col gap-4">
              <div className="ring-hairline flex items-center gap-3 rounded-card bg-fill-faint px-3.5 py-3 ring-line-hair ring-inset">
                <AccountAvatar
                  name={signedInSession.user.name}
                  image={signedInSession.user.image}
                  size="md"
                />
                <span className="flex min-w-0 flex-col gap-px">
                  <span className="truncate text-body-lg font-semibold text-fg">
                    {signedInSession.user.name}
                  </span>
                  <span className="truncate text-label text-fg-muted">
                    {signedInSession.user.email}
                  </span>
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant="accent"
                  size="large"
                  loading={authorize.isPending}
                  leftIcon={
                    <AccountAvatar
                      name={signedInSession.user.name}
                      image={signedInSession.user.image}
                      size="xs"
                    />
                  }
                  className="gap-2 text-body-lg font-semibold"
                  onClick={() => authorize.mutate()}
                >
                  <span>Continue as {signedInSession.user.name}</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="large"
                  disabled={authorize.isPending}
                  className="text-body-lg font-medium"
                  onClick={() => {
                    setContinueError(undefined);
                    setUseAnotherAccount(true);
                  }}
                >
                  Use another account
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {metadata.isPending && <Skeleton className="h-10 w-full rounded-capsule" />}
              {probe?.ok &&
                availableProviders.map((provider) => {
                  const { label, icon, variant } = PROVIDERS[provider];
                  return (
                    <Button
                      key={provider}
                      type="button"
                      variant={variant}
                      size="large"
                      leftIcon={icon}
                      className={
                        variant === "accent"
                          ? "gap-2.5 text-body-lg font-semibold [&_svg]:size-4"
                          : "gap-2.5 text-body-lg font-medium [&_svg]:size-4"
                      }
                      onClick={() => {
                        saveLastUsedProvider(service, provider);
                        if (desktopSignIn && "state" in desktopSignIn) {
                          leaveApp(
                            desktopSignInHref(
                              service,
                              provider,
                              desktopSignIn.state,
                              desktopSignIn.codeChallenge,
                            ),
                          );
                          return;
                        }
                        // OAuth leaves this origin and returns to Web home; save returnPath so guards restore it.
                        saveReturnPath(service, returnPath);
                        leaveApp(signInHref(service, provider));
                      }}
                    >
                      <span>{label}</span>
                      {lastUsedProvider === provider && (
                        <span
                          className={
                            variant === "accent"
                              ? "inline-flex h-5 items-center rounded-capsule bg-fill-primary-dim px-2 text-caption font-medium text-fg-on-accent"
                              : "ring-hairline inline-flex h-5 items-center rounded-capsule bg-surface-card px-2 text-caption font-medium text-fg-muted ring-line"
                          }
                        >
                          Last used
                        </span>
                      )}
                    </Button>
                  );
                })}
            </div>
          )}
          <ul className="m-0 flex list-none flex-col gap-2.5 border-t border-line-hair pt-4 pl-0 text-body-sm text-fg-muted">
            <li className="flex gap-2.5">
              <LockIcon />
              Terminal content is end-to-end encrypted; the Relay and we cannot see it.
            </li>
            <li className="flex gap-2.5">
              <LaptopIcon className="mt-0.5 flex-none" />
              <span>{secondNote}</span>
            </li>
          </ul>
        </div>
      </main>
      <ServiceFooter service={service} />
    </div>
  );
}

const route = getRouteApi("/login");

/** Page for `/login`: notices arrive via history state and the original path arrives via the `redirect` search param. */
export function LoginPage() {
  const search = route.useSearch();
  const service = selectedService(search);
  const notice = useLocation({
    select: (location) => readAccountNotice(location.state.accountNotice),
  });
  if (!service) return <MissingService />;
  const desktopSignIn =
    search.desktop_state && search.code_challenge
      ? {
          state: search.desktop_state,
          codeChallenge: search.code_challenge,
          ...(search.computer && { computer: search.computer }),
        }
      : undefined;
  return (
    <SignInPage
      key={service.origin}
      service={service}
      notice={notice}
      returnPath={search.redirect}
      desktopSignIn={desktopSignIn}
    />
  );
}
