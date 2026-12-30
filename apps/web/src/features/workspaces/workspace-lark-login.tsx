import type { AccountProvider } from "@sigo/accounts/contract";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { Button, Input } from "../../ui/index.ts";
import { signInHref } from "../account/account-api.ts";
import { Brand } from "../account/account-chrome.tsx";
import { saveReturnPath } from "../account/account-session.ts";
import { useLastLarkAddress } from "../account/lark-address.ts";
import {
  clearLark,
  LarkProblem,
  decideLark,
  linkLark,
  linkWithExistingLark,
  startLark,
  launchLark,
  larkAddressFlow,
  type LarkResult,
} from "../account/lark-login.ts";
import { leaveApp, pageOrigin } from "../account/page-location.ts";
import { PROVIDERS } from "../account/sign-in-providers.tsx";
import { signOut } from "../account/sign-out.ts";
import type { WorkspaceJoinState } from "./workspace-join-state.ts";

interface Props {
  service: URL;
  token?: string;
  path: string;
  state?: WorkspaceJoinState;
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
  const [otherAddress, setOtherAddress] = useState("");
  const [newConflict, setNewConflict] = useState<LarkResult>();

  const remembered = useLastLarkAddress(service);
  const [previous] = useState(() => (token ? undefined : larkAddressFlow(service)));
  const [address, setAddress] = useState(previous?.address ?? remembered?.address ?? "");
  const mismatch = result?.lark === "mismatch" ? result : undefined;
  const name =
    state && "workspace" in state ? state.workspace.name : (previous?.name ?? "this Workspace");
  const begin = useMutation({
    mutationFn: async (action: "start" | "create" | "switch" | "existing") => {
      saveReturnPath(service, path);
      if (action === "existing") {
        leaveApp(await linkWithExistingLark(service, otherAddress));
        return;
      }
      if (action === "start") {
        leaveApp(
          token
            ? await startLark(service, token, path)
            : await launchLark(service, { address }, path),
        );
        return;
      }
      const pending = choice?.pending ?? conflict?.pending;
      if (!pending) throw new LarkProblem("expired");
      if (action === "switch") await signOut(service);
      const response = await decideLark(service, pending, action);
      if (!response) return;
      if ("lark" in response) {
        setNewConflict(response);
        return;
      }
      const target = new URL("/", pageOrigin());
      target.searchParams.set("service", service.origin);
      target.hash = new URLSearchParams({
        handoff: response.handoff,
        workspace: response.workspace,
      }).toString();
      leaveApp(target.href);
    },
  });
  const code = begin.error instanceof LarkProblem ? begin.error.code : undefined;
  const expired = code === "expired";
  const current = newConflict ?? result;
  const choice = !expired && current?.lark === "choice" ? current : undefined;
  const conflict = !expired && current?.lark === "conflict" ? current : undefined;
  const error = code ?? result?.lark;
  const enteringAddress = !token && !choice && !mismatch && !conflict;
  const problem =
    error === "unavailable"
      ? "Could not sign in with this address. Check the spelling or ask the Owner to confirm Lark is set up."
      : error === "cancelled"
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
    state?.kind === "signedOut" && state.source === "invitation"
      ? state.inviterName +
        " invited you to join as a " +
        (state.role === "member" ? "Member" : "Guest") +
        ". Sign in to continue."
      : "Sign in to continue.";
  if (enteringAddress) {
    title = "Sign in with Lark";
    body =
      remembered && !previous
        ? "You last signed in to " + remembered.name + ". Use the same address or enter another."
        : "Ask your Workspace Owner for the address.";
  } else if (choice) {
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
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (enteringAddress && address.trim() && !begin.isPending) begin.mutate("start");
          }}
          className="mx-auto flex w-full max-w-98 flex-1 flex-col justify-center px-3 pt-5 pb-10 text-center sm:px-4 sm:pt-6 sm:pb-24"
        >
          <h1 className="m-0 text-display-sm font-semibold tracking-[-0.01em] text-balance">
            {title}
          </h1>
          <p className="m-0 mt-1.5 text-body-lg text-balance text-fg-muted">{body}</p>
          {enteringAddress && (
            <Input
              className="mt-6 text-left"
              label="Workspace address"
              value={address}
              spellCheck={false}
              autoCapitalize="none"
              autoComplete="off"
              maxLength={63}
              disabled={begin.isPending}
              error={problem}
              onChange={(event) => {
                begin.reset();
                setAddress(event.target.value);
              }}
            />
          )}
          {!enteringAddress && problem && (
            <p role="alert" className="m-0 mt-6 text-body text-danger">
              {problem}
            </p>
          )}
          <div className="mt-7 flex flex-col gap-2 [&_button]:min-h-12 sm:[&_button]:min-h-10">
            {existing && choice ? (
              <>
                {providers.map((provider) => (
                  <Button
                    type="button"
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
                ))}
                <Input
                  label="Another Workspace address"
                  value={otherAddress}
                  onChange={(event) => setOtherAddress(event.target.value)}
                  hint="Use another Workspace where you already sign in with Lark."
                />
                <Button
                  type="button"
                  disabled={!otherAddress.trim() || begin.isPending}
                  onClick={() => begin.mutate("existing")}
                >
                  Sign in with existing Lark
                </Button>
              </>
            ) : choice ? (
              <>
                <Button
                  type="button"
                  variant="primary"
                  size="large"
                  disabled={begin.isPending}
                  onClick={() => setExisting(true)}
                >
                  I already use Sigo
                </Button>
                <Button
                  type="button"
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
                type={enteringAddress ? "submit" : "button"}
                loading={begin.isPending}
                disabled={enteringAddress && !address.trim()}
                onClick={
                  enteringAddress ? undefined : () => begin.mutate(conflict ? "switch" : "start")
                }
              >
                {enteringAddress && begin.isPending
                  ? "Checking address..."
                  : conflict
                    ? "Switch account"
                    : mismatch
                      ? "Use another account"
                      : "Continue with Lark"}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="large"
              disabled={begin.isPending}
              onClick={() => {
                clearLark(service);
                if (previous?.mobile)
                  leaveApp("sigo://lark?attempt=" + previous.mobile + "&lark=cancelled");
                else onBack();
              }}
            >
              {choice || conflict
                ? "Cancel"
                : mismatch || enteringAddress
                  ? "Back"
                  : "Other ways to sign in"}
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
