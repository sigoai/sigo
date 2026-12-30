import type { AccountProvider } from "@sigo/accounts/contract";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { signInHref } from "../account/account-api.ts";
import { Brand } from "../account/account-chrome.tsx";
import { saveReturnPath } from "../account/account-session.ts";
import {
  clearLark,
  decideLark,
  linkLark,
  startLark,
  type LarkResult,
} from "../account/lark-login.ts";
import { leaveApp, pageOrigin } from "../account/page-location.ts";
import { PROVIDERS } from "../account/sign-in-page.tsx";
import { signOut } from "../account/sign-out.ts";
import type { WorkspaceJoinState } from "./workspace-join-state.ts";

interface Props {
  service: URL;
  token: string;
  path: string;
  state: WorkspaceJoinState;
  providers: readonly AccountProvider[];
  result: LarkResult | undefined;
  onBack: () => void;
}

export function WorkspaceLarkLogin({
  service,
  token,
  path,
  state,
  providers,
  result,
  onBack,
}: Props) {
  const [existing, setExisting] = useState(false);
  const [newConflict, setNewConflict] = useState<LarkResult>();

  const mismatch = result?.lark === "mismatch" ? result : undefined;
  const name = "workspace" in state ? state.workspace.name : "this Workspace";
  const begin = useMutation({
    mutationFn: async (action: "start" | "create" | "switch") => {
      saveReturnPath(service, path);
      if (action === "start") {
        leaveApp(await startLark(service, token, path));
        return;
      }
      const pending = choice?.pending ?? conflict?.pending;
      if (!pending) throw new Error("expired");
      if (action === "switch") await signOut(service);
      const response = await decideLark(service, pending, action);
      if ("lark" in response) {
        setNewConflict(response);
        return;
      }
      const target = new URL("/", pageOrigin());
      target.searchParams.set("service", service.origin);
      target.hash = new URLSearchParams({ handoff: response.handoff }).toString();
      leaveApp(target.href);
    },
  });
  const expired = begin.error?.message === "expired";
  const current = newConflict ?? result;
  const choice = !expired && current?.lark === "choice" ? current : undefined;
  const conflict = !expired && current?.lark === "conflict" ? current : undefined;
  const error = begin.error?.message ?? result?.lark;
  const problem =
    error === "cancelled"
      ? "You cancelled sign-in. Try again or choose another way."
      : error === "expired"
        ? "Your sign-in expired. Start again with Lark."
        : error === "limited"
          ? "Too many attempts. Wait a minute and try again."
          : error === "failed"
            ? "Lark could not sign you in. Ask the Owner to check the app, then try again."
            : begin.isError
              ? "Check your connection and try again."
              : undefined;

  let title = "Join " + name + "?";
  let body =
    state.kind === "signedOut" && state.source === "invitation"
      ? state.inviterName +
        " invited you to join as a " +
        (state.role === "member" ? "Member" : "Guest") +
        ". Sign in to continue."
      : "Sign in to continue.";
  if (choice) {
    title = existing ? "Link Lark to your account" : "New to Sigo?";
    body = existing
      ? "Sign in the way you usually do. You can then use Lark to sign in to the same account."
      : "You signed in with " +
        choice.company +
        " on Lark. If you already use Sigo, link Lark to keep your Bots and computers.";
  } else if (mismatch) {
    title = name + " is for " + mismatch.company;
    body = "Use your " + mismatch.company + " account in Lark to join this Workspace.";
  } else if (conflict) {
    title = "Lark is already linked";
    body =
      "This Lark account belongs to " +
      conflict.name +
      ". Switch to " +
      conflict.name +
      " to continue to " +
      name +
      ".";
  }

  return (
    <div className="flex min-h-dvh bg-surface-ground p-2 font-sans text-fg antialiased">
      <main className="ring-hairline m-0 flex max-w-none min-w-0 flex-1 flex-col rounded-card bg-surface-pane p-0 ring-line">
        <header data-slot="lark-brand" className="flex h-11 items-center px-3.5">
          <Brand />
        </header>
        <section className="mx-auto flex w-full max-w-98 flex-1 flex-col justify-center px-3 pt-5 pb-10 text-center sm:px-4 sm:pt-6 sm:pb-24">
          <h1 className="m-0 text-display-sm font-semibold tracking-[-0.01em] text-balance">
            {title}
          </h1>
          <p className="m-0 mt-1.5 text-body-lg text-balance text-fg-muted">{body}</p>
          {problem && (
            <p role="alert" className="m-0 mt-6 text-body text-danger">
              {problem}
            </p>
          )}
          <div className="mt-7 flex flex-col gap-2 [&_button]:min-h-12 sm:[&_button]:min-h-10">
            {existing && choice ? (
              providers.map((provider) => (
                <Button
                  key={provider}
                  variant="secondary"
                  size="large"
                  leftIcon={PROVIDERS[provider].icon}
                  onClick={() => {
                    saveReturnPath(service, path);
                    const url = new URL(signInHref(service, provider));
                    linkLark(service, url);
                    leaveApp(url.href);
                  }}
                >
                  {PROVIDERS[provider].label}
                </Button>
              ))
            ) : choice ? (
              <>
                <Button
                  variant="primary"
                  size="large"
                  disabled={begin.isPending || !providers.length}
                  onClick={() => setExisting(true)}
                >
                  I already use Sigo
                </Button>
                <Button
                  variant="secondary"
                  size="large"
                  loading={begin.isPending}
                  onClick={() => begin.mutate("create")}
                >
                  Create account
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                size="large"
                loading={begin.isPending}
                onClick={() => begin.mutate(conflict ? "switch" : "start")}
              >
                {conflict
                  ? "Switch account"
                  : mismatch
                    ? "Use another account"
                    : "Continue with Lark"}
              </Button>
            )}
            <Button
              variant="ghost"
              size="large"
              disabled={begin.isPending}
              onClick={() => {
                clearLark(service);
                onBack();
              }}
            >
              {choice || conflict ? "Cancel" : mismatch ? "Back" : "Other ways to sign in"}
            </Button>
          </div>
        </section>
      </main>
    </div>
  );
}
