import { describeSignInConflict } from "@sigo/accounts/contract";
import { clearServiceAccountQueries } from "@sigo/accounts/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useLocation } from "@tanstack/react-router";
import { useState } from "react";

import { Alert, AlertDescription, Button, Skeleton } from "../../ui/index.ts";
import type { LarkPageProblem } from "../workspaces/workspace-lark-login-copy.ts";
import { WorkspaceLarkLogin } from "../workspaces/workspace-lark-login.tsx";
import { AccountSessionExpired } from "./account-api.ts";
import { AccountAvatar, Brand, LaptopIcon, LockIcon } from "./account-chrome.tsx";
import {
  readAccountNotice,
  unreachedComputersMessage,
  useBrowserAccountSession,
  type AccountNotice,
} from "./account-session.ts";
import { MissingService } from "./account-states.tsx";
import { DesktopUpdatePage } from "./desktop-update-page.tsx";
import { larkAddressFlow } from "./lark-login.ts";
import { selectedService } from "./service-choice.ts";
import { serviceMetadataQuery } from "./service-metadata.ts";
import { ServiceFooter, serviceProblemMessage } from "./service-switch.tsx";
import { SignInWays } from "./sign-in-ways.tsx";
import { useSignOut } from "./sign-out.ts";

// Sign-in page (WebPair board, route `/login`). After sign-in, returns to `returnPath` (original path from the guard) or falls back to "My computers".

type DesktopSignInApproval = {
  readonly cli: boolean;
  readonly approve: (accountId: string) => Promise<void>;
  readonly computer?: string | undefined;
};

function signInCopy(
  desktopSignIn: DesktopSignInApproval | undefined,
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
  if (desktopSignIn.cli) {
    return {
      heading: "Sign in to Sigo CLI",
      subtitle: "Continue only if you started sigo login in your terminal.",
      secondNote: "Your terminal and browser keep separate account sessions.",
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
    subtitle: "Choose an account to continue. You can confirm the sign-in after signing in here.",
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
  desktopSignIn: DesktopSignInApproval | undefined;
}) {
  const path = returnPath ?? "/login";
  const pendingLark = larkAddressFlow(service, path);
  // The page that asks for a Workspace name, and why going to Lark directly did not work.
  const [lark, setLark] = useState<{ failed?: LarkPageProblem | undefined } | undefined>(() =>
    pendingLark ? {} : undefined,
  );
  const queryClient = useQueryClient();
  const [useAnotherAccount, setUseAnotherAccount] = useState(false);
  const [continueError, setContinueError] = useState<"expired" | "failed" | undefined>(undefined);
  const [unreached, setUnreached] = useState<readonly string[]>();
  // The next sign-in replaces this browser's session, so leaving the account signs out of it.
  const leaveAccount = useSignOut(service, (names) => {
    setUnreached(names);
    setUseAnotherAccount(true);
  });

  const metadata = useQuery(serviceMetadataQuery(service));
  const sessionQuery = useBrowserAccountSession(desktopSignIn ? service : undefined);

  // Security invariant (decision 0104): Desktop authorization is only minted in response to an explicit click on Continue as.
  const authorize = useMutation({
    mutationFn: async () => {
      if (!desktopSignIn || !signedInSession) {
        throw new AccountSessionExpired("Account session required.");
      }
      await desktopSignIn.approve(signedInSession.user.id);
    },
    onMutate: () => {
      setContinueError(undefined);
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
  const canUseLark = probe?.ok && probe.metadata.lark;
  if (lark && canUseLark) {
    return (
      <WorkspaceLarkLogin
        service={service}
        path={path}
        providers={probe.metadata.providers}
        result={pendingLark?.result}
        failed={lark.failed}
        onBack={() => setLark(undefined)}
      />
    );
  }
  const notTold =
    unreached ??
    (typeof notice === "object" && notice.kind === "signed-out" ? notice.unreached : []);
  const conflict =
    typeof notice === "object" && notice.kind === "account-exists" ? notice.conflict : undefined;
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
          {notTold.length > 0 && (
            <Alert role="status">
              <AlertDescription>{unreachedComputersMessage(notTold)}</AlertDescription>
            </Alert>
          )}
          {leaveAccount.isError && (
            <Alert variant="destructive">
              <AlertDescription>Could not sign out. Try again.</AlertDescription>
            </Alert>
          )}
          {conflict && (
            <p role="alert" className="m-0 text-center text-body-lg text-balance text-fg">
              {describeSignInConflict(conflict)}
            </p>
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
                Could not authorize this sign-in with your current browser session. Sign in below to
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
                    {signedInSession.user.email || signedInSession.user.name}
                  </span>
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant="primary"
                  size="large"
                  loading={authorize.isPending}
                  disabled={leaveAccount.isPending}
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
                  loading={leaveAccount.isPending}
                  disabled={authorize.isPending}
                  className="text-body-lg font-medium"
                  onClick={() => {
                    setContinueError(undefined);
                    leaveAccount.mutate();
                  }}
                >
                  Use another account
                </Button>
              </div>
            </div>
          ) : (
            <SignInWays
              service={service}
              providers={probe?.ok ? probe.metadata.providers : []}
              pending={metadata.isPending}
              conflict={conflict}
              returnPath={returnPath}
              lark={canUseLark ? { path, onEnterName: (failed) => setLark({ failed }) } : undefined}
            />
          )}
          <ul className="m-0 flex list-none flex-col gap-2.5 border-t border-line-hair pt-4 pl-0 text-label leading-4.5 text-fg-muted">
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
  if (search.desktop_state !== undefined || search.code_challenge !== undefined) {
    return <DesktopUpdatePage />;
  }
  if (!service) return <MissingService />;
  return (
    <SignInPage
      key={service.origin}
      service={service}
      notice={notice}
      returnPath={search.redirect}
      desktopSignIn={undefined}
    />
  );
}
