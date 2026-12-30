import type { AccountSession } from "@sigo/accounts/contract";
import { useQueryErrorResetBoundary, useSuspenseQuery } from "@tanstack/react-query";
import { CatchBoundary, type ErrorComponentProps } from "@tanstack/react-router";
import { Suspense, type ReactNode } from "react";

import { RoutePending } from "../../route-states.tsx";
import { accountSessionQuery } from "../account/account-session.ts";
import { AccountUnreachable } from "../account/account-states.tsx";
import { DesktopHostAuthPending } from "./desktop-host-auth-pending.tsx";
import type { DesktopHost } from "./desktop-host.ts";

interface DesktopAccountPageProps {
  readonly desktopHost: DesktopHost;
  readonly service: URL;
  readonly children: (account: NonNullable<AccountSession>) => ReactNode;
}

/**
 * A page of the account in one Desktop tab. It waits for the Service, and fails, in its own tab, so that
 * the Bots of this computer in the other tabs do not.
 */
export function DesktopAccountPage(props: DesktopAccountPageProps) {
  return (
    <CatchBoundary getResetKey={() => props.service.origin} errorComponent={LoadError}>
      <Suspense fallback={<RoutePending />}>
        <SignedInPage {...props} />
      </Suspense>
    </CatchBoundary>
  );
}

function LoadError({ reset }: ErrorComponentProps) {
  const queries = useQueryErrorResetBoundary();
  return (
    <AccountUnreachable
      onRetry={() => {
        // Without this the page would throw the failure it already knows.
        queries.reset();
        reset();
      }}
    />
  );
}

function SignedInPage({ desktopHost, service, children }: DesktopAccountPageProps) {
  const account = useSuspenseQuery(accountSessionQuery(service, desktopHost)).data;
  if (!account) return <DesktopHostAuthPending service={service} desktopHost={desktopHost} />;
  return children(account);
}
