import {
  CLI_SIGN_IN_REQUESTS_PATH,
  DESKTOP_SIGN_IN_REQUESTS_PATH,
  desktopSignInBrowserSchema,
} from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Skeleton } from "../../ui/index.ts";
import { AccountSessionExpired, readAccountBearerToken } from "./account-api.ts";
import { Brand } from "./account-chrome.tsx";
import { MissingService } from "./account-states.tsx";
import { ServiceFooter } from "./service-switch.tsx";
import { SignInPage } from "./sign-in-page.tsx";

export function DesktopSignInRequestPage({
  service,
  requestId,
  cli = false,
}: {
  service: URL | undefined;
  requestId: string;
  cli?: boolean;
}) {
  if (!service) return <MissingService />;
  return (
    <DesktopRequest
      key={`${service.origin}/${requestId}`}
      service={service}
      requestId={requestId}
      cli={cli}
    />
  );
}

function DesktopRequest({
  service,
  requestId,
  cli,
}: {
  service: URL;
  requestId: string;
  cli: boolean;
}) {
  const client = cli ? "CLI" : "Desktop";
  const queryClient = useQueryClient();
  const [approval, setApproval] = useState<"ready" | "checking" | "uncertain">("ready");
  const path = cli ? CLI_SIGN_IN_REQUESTS_PATH : DESKTOP_SIGN_IN_REQUESTS_PATH;
  const endpoint = new URL(`${path}/${requestId}`, service);
  const status = useQuery({
    queryKey: ["desktop-sign-in-request", client, service.origin, requestId],
    queryFn: async ({ signal }) => {
      const response = await fetch(endpoint, { credentials: "omit", redirect: "error", signal });
      if (response.status === 404) return { state: "expired" } as const;
      if (!response.ok) throw new Error("Couldn't check Desktop sign-in.");
      return desktopSignInBrowserSchema.parse(await response.json());
    },
    refetchInterval: ({ state }) =>
      state.data?.state === "waiting" || state.data?.state === "approved" ? 1_000 : false,
  });

  if (status.data?.state === "waiting" && !status.isError && approval !== "uncertain") {
    const returnPath = `/${client.toLowerCase()}/connected?${new URLSearchParams({
      service: service.origin,
      [cli ? "cli_request" : "desktop_request"]: requestId,
    })}`;
    return (
      <SignInPage
        service={service}
        notice={undefined}
        returnPath={returnPath}
        desktopSignIn={{
          cli,
          computer: status.data.computer,
          approve: async (accountId) => {
            const bearer = readAccountBearerToken(service);
            if (!bearer) throw new AccountSessionExpired();
            setApproval("checking");
            try {
              const response = await fetch(`${endpoint.href}/approve`, {
                method: "POST",
                headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
                body: JSON.stringify({ accountId }),
                credentials: "omit",
                redirect: "error",
              });
              if (response.status === 401)
                throw new AccountSessionExpired("Account session expired.");
              if (!response.ok) throw new Error("Couldn't approve Desktop sign-in.");
              await status.refetch({ throwOnError: true });
              setApproval("ready");
            } catch (error) {
              setApproval(error instanceof AccountSessionExpired ? "ready" : "uncertain");
              throw error;
            }
          },
        }}
      />
    );
  }

  const state = status.data?.state;
  const complete = state === "complete";
  const waiting = state === "approved";
  const uncertain = approval === "uncertain";
  const checking = approval === "checking";
  const review = async () => {
    const updated = await status.refetch();
    if (!updated.isSuccess) return;
    if (updated.data.state === "waiting") {
      await queryClient.invalidateQueries({ queryKey: accountQueryKeys.session(service.origin) });
    }
    setApproval("ready");
  };
  const heading = uncertain
    ? "Couldn't confirm Desktop sign-in"
    : status.isError
      ? "Couldn't check Desktop sign-in"
      : complete
        ? "Connected to Sigo"
        : waiting
          ? "Finishing Desktop sign-in"
          : "Sign-in did not complete";
  const detail =
    cli && (complete || waiting)
      ? "Return to your terminal to finish signing in."
      : uncertain
        ? "Review the request again, or check Sigo Desktop and start a new sign-in there."
        : status.isError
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
          aria-label={`${client} sign-in status`}
          role="status"
          className="ring-hairline box-border flex w-full max-w-100 flex-col items-center gap-6 rounded-panel bg-surface-card px-7 pt-8 pb-7 text-center shadow-rest ring-line-hair"
        >
          {status.isPending || checking ? (
            <Skeleton className="h-10 w-full rounded-capsule" />
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <h1 className="m-0 text-headline font-semibold tracking-[-0.01em] text-fg">
                  {heading.replace("Desktop", client)}
                </h1>
                <p className="m-0 text-body-lg text-fg-muted">
                  {detail.replace("Sigo Desktop", cli ? "sigo login" : "Sigo Desktop")}
                </p>
              </div>
              {(uncertain || status.isError) && (
                <Button
                  type="button"
                  variant="primary"
                  loading={status.isFetching}
                  onClick={() => void (uncertain ? review() : status.refetch())}
                >
                  {uncertain ? "Review sign-in" : "Try again"}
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
