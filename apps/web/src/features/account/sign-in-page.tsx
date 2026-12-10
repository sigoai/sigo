import type { AccountProvider } from "@sigo/accounts/contract";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Alert, AlertDescription, Button, Skeleton } from "../../ui/index.ts";
import { desktopSignInHref, probeService, signInHref } from "./account-api.ts";
import { Brand, LaptopIcon, LockIcon } from "./account-chrome.tsx";
import { readAccountNotice, saveReturnPath, type AccountNotice } from "./account-session.ts";
import { MissingService } from "./account-states.tsx";
import { AppleMark, GitHubMark, GoogleMark } from "./brand-icons.tsx";
import { readLastUsedProvider, saveLastUsedProvider } from "./last-used-provider.ts";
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

interface DesktopSignInParams {
  readonly state: string;
  readonly codeChallenge: string;
}

function SignInPage({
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
  const metadata = useQuery({
    queryKey: ["service-metadata", service.origin],
    queryFn: ({ signal }) => probeService(service, signal),
    retry: false,
  });
  const probe = metadata.data;
  const lastUsedProvider = readLastUsedProvider(service);
  const availableProviders = probe?.ok
    ? desktopSignIn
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
              Sign in to Sigo
            </h1>
            <p className="m-0 text-body-lg text-fg-muted">
              After signing in, you can see every computer on your account and open a terminal to
              keep working.
            </p>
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
          {probe && !probe.ok && (
            <Alert variant="destructive">
              <AlertDescription>{serviceProblemMessage(probe, service)}</AlertDescription>
            </Alert>
          )}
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
                      if (desktopSignIn) {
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
          <ul className="m-0 flex list-none flex-col gap-2.5 border-t border-line-hair pt-4 pl-0 text-body-sm text-fg-muted">
            <li className="flex gap-2.5">
              <LockIcon />
              Terminal content is end-to-end encrypted; the Relay and we cannot see it.
            </li>
            <li className="flex gap-2.5">
              <LaptopIcon className="mt-0.5 flex-none" />
              No computer yet? Install Sigo on a computer and sign in with the same account.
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
      ? { state: search.desktop_state, codeChallenge: search.code_challenge }
      : undefined;
  return (
    <SignInPage
      service={service}
      notice={notice}
      returnPath={search.redirect}
      desktopSignIn={desktopSignIn}
    />
  );
}
