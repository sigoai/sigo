import { DESKTOP_SIGN_IN_REQUESTS_PATH, desktopSignInBrowserSchema } from "@sigo/accounts/contract";
import { useQuery } from "@tanstack/react-query";

import { Button, Skeleton } from "../../ui/index.ts";
import { AccountSessionExpired, readAccountBearerToken } from "./account-api.ts";
import { Brand } from "./account-chrome.tsx";
import { MissingService } from "./account-states.tsx";
import { ServiceFooter } from "./service-switch.tsx";
import { SignInPage } from "./sign-in-page.tsx";

export function DesktopSignInRequestPage({
  service,
  requestId,
}: {
  service: URL | undefined;
  requestId: string;
}) {
  if (!service) return <MissingService />;
  return (
    <DesktopRequest
      key={`${service.origin}/${requestId}`}
      service={service}
      requestId={requestId}
    />
  );
}

function DesktopRequest({ service, requestId }: { service: URL; requestId: string }) {
  const endpoint = new URL(`${DESKTOP_SIGN_IN_REQUESTS_PATH}/${requestId}`, service);
  const status = useQuery({
    queryKey: ["desktop-sign-in-request", service.origin, requestId],
    queryFn: async ({ signal }) => {
      const response = await fetch(endpoint, { credentials: "omit", redirect: "error", signal });
      if (response.status === 404) return { state: "expired" } as const;
      if (!response.ok) throw new Error("Couldn't check Desktop sign-in.");
      return desktopSignInBrowserSchema.parse(await response.json());
    },
    refetchInterval: ({ state }) =>
      state.data?.state === "waiting" || state.data?.state === "approved" ? 1_000 : false,
  });

  if (status.data?.state === "waiting" && !status.isError) {
    const returnPath = `/desktop/connected?${new URLSearchParams({
      service: service.origin,
      desktop_request: requestId,
    })}`;
    return (
      <SignInPage
        service={service}
        notice={undefined}
        returnPath={returnPath}
        desktopSignIn={{
          requestId,
          computer: status.data.computer,
          approve: async (accountId) => {
            const bearer = readAccountBearerToken(service);
            if (!bearer) throw new AccountSessionExpired();
            const response = await fetch(`${endpoint.href}/approve`, {
              method: "POST",
              headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
              body: JSON.stringify({ accountId }),
              credentials: "omit",
              redirect: "error",
            });
            const updated = await status.refetch();
            if (response.status === 401)
              throw new AccountSessionExpired("Account session expired.");
            if (!response.ok && (response.status !== 409 || updated.data?.state === "waiting"))
              throw new Error("Couldn't approve Desktop sign-in.");
          },
        }}
      />
    );
  }

  const state = status.data?.state;
  const complete = state === "complete";
  const waiting = state === "approved";
  const heading = status.isError
    ? "Couldn't check Desktop sign-in"
    : complete
      ? "Connected to Sigo"
      : waiting
        ? "Finishing Desktop sign-in"
        : "Sign-in did not complete";
  const detail = status.isError
    ? "Check your connection, then try again."
    : complete
      ? "Sigo Desktop is signed in. You can close this tab."
      : waiting
        ? "You can close this tab. Sigo Desktop will finish signing in."
        : state === "canceled"
          ? "This request was canceled. Start again from Sigo Desktop."
          : "This request expired. Start again from Sigo Desktop.";

  return (
    <div className="flex min-h-dvh flex-col bg-surface-ground font-sans text-body text-fg antialiased">
      <header data-layout="plain">
        <Brand />
      </header>
      <main className="mx-0 flex w-full max-w-none flex-1 items-start justify-center px-4 pt-22 pb-12">
        <section
          aria-label="Desktop sign-in status"
          role="status"
          className="ring-hairline box-border flex w-full max-w-100 flex-col items-center gap-6 rounded-panel bg-surface-card px-7 pt-8 pb-7 text-center shadow-rest ring-line-hair"
        >
          {status.isPending ? (
            <Skeleton className="h-10 w-full rounded-capsule" />
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <h1 className="m-0 text-headline font-semibold tracking-[-0.01em] text-fg">
                  {heading}
                </h1>
                <p className="m-0 text-body-lg text-fg-muted">{detail}</p>
              </div>
              {status.isError && (
                <Button type="button" variant="accent" onClick={() => void status.refetch()}>
                  Try again
                </Button>
              )}
            </>
          )}
        </section>
      </main>
      <ServiceFooter service={service} />
    </div>
  );
}
