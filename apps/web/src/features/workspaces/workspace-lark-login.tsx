import type { AccountProvider } from "@sigo/accounts/contract";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { signInHref } from "../account/account-api.ts";
import { Brand } from "../account/account-chrome.tsx";
import { saveReturnPath } from "../account/account-session.ts";
import { LarkMark } from "../account/brand-icons.tsx";
import { clearLark, linkLark } from "../account/lark-login.ts";
import { LarkNameInput } from "../account/lark-name-input.tsx";
import { leaveApp } from "../account/page-location.ts";
import { PROVIDERS } from "../account/sign-in-providers.tsx";
import { useLarkLogin, type LarkLoginTarget } from "./use-lark-login.ts";
import type { WorkspaceJoinState } from "./workspace-join-state.ts";
import { larkPageCopy, larkProblem } from "./workspace-lark-login-copy.ts";

interface Props extends LarkLoginTarget {
  state?: WorkspaceJoinState;
  providers: readonly AccountProvider[];
  onBack: () => void;
}

/** One question at a time while someone signs in with Lark (board WebLarkLogin). */
export function WorkspaceLarkLogin({ state, providers, onBack, ...target }: Props) {
  const { service, link, path, token } = target;
  const login = useLarkLogin(target);
  const { address, choice, conflict, mismatch, opening, pending } = login;
  const [usesSigo, setUsesSigo] = useState(false);
  const [otherAddress, setOtherAddress] = useState("");
  // Linking needs a recent sign-in. Signing in the usual way finishes it.
  const existing = usesSigo || login.problem === "sign_in_again";
  const enteringAddress = !token && !link && !choice && !mismatch && !conflict;
  // Cancelling a question keeps the Account. Only this choice signs out.
  const asksForAccount = link?.account && !choice && !mismatch && !conflict;
  const problem = larkProblem(login.problem);
  const { title, body } = larkPageCopy({
    name: state && "workspace" in state ? state.workspace.name : (login.name ?? "this Workspace"),
    state,
    link: link && { account: link.account, name: login.name },
    remembered: login.remembered,
    enteringAddress,
    existing,
    opening,
    choice: choice?.company,
    mismatch: mismatch?.company,
    conflict: conflict?.name,
  });

  return (
    <div className="flex min-h-dvh bg-surface-ground p-2 font-sans text-fg antialiased">
      <main className="ring-hairline m-0 flex max-w-none min-w-0 flex-1 flex-col rounded-card bg-surface-pane p-0 ring-line">
        <header data-slot="lark-brand" className="flex h-11 items-center px-3.5">
          <Brand />
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (enteringAddress && address.trim() && !pending) login.begin("start");
          }}
          className="mx-auto flex w-full max-w-98 flex-1 flex-col justify-center px-3 pt-5 pb-10 text-center sm:px-4 sm:pt-6 sm:pb-24"
        >
          <h1 className="m-0 text-display-sm font-semibold tracking-[-0.01em] text-balance">
            {title}
          </h1>
          <p className="m-0 mt-1.5 text-body-lg text-balance text-fg-muted">{body}</p>
          {enteringAddress && (
            <div className="mt-6">
              <LarkNameInput
                autoFocus
                value={address}
                disabled={pending}
                error={problem}
                onChange={login.type}
              />
            </div>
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
                <p className="m-0 mt-4 text-body text-balance text-fg-muted">
                  Or use another Workspace where you already sign in with Lark.
                </p>
                <LarkNameInput value={otherAddress} onChange={setOtherAddress} />
                <Button
                  type="button"
                  disabled={!otherAddress.trim() || pending}
                  onClick={() => login.begin("existing", otherAddress)}
                >
                  Sign in with existing Lark
                </Button>
              </>
            ) : choice && link?.account ? (
              <Button
                type="button"
                variant="primary"
                size="large"
                loading={pending}
                onClick={() => login.begin("link")}
              >
                Link Lark
              </Button>
            ) : choice ? (
              <>
                <Button
                  type="button"
                  variant="primary"
                  size="large"
                  disabled={pending}
                  onClick={() => setUsesSigo(true)}
                >
                  I already use Sigo
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="large"
                  loading={pending}
                  onClick={() => login.begin("create")}
                >
                  Create account
                </Button>
              </>
            ) : (
              <Button
                variant={conflict || mismatch ? "primary" : "secondary"}
                size="large"
                type={enteringAddress ? "submit" : "button"}
                leftIcon={conflict || mismatch ? undefined : <LarkMark />}
                className="gap-2.5 [&_img]:size-4.5"
                loading={pending && !opening}
                disabled={opening || (enteringAddress && !address.trim())}
                onClick={
                  enteringAddress ? undefined : () => login.begin(conflict ? "switch" : "start")
                }
              >
                {opening
                  ? "Opening Lark…"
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
              disabled={pending && !opening}
              onClick={() => {
                clearLark(service);
                if (login.mobile)
                  leaveApp("sigo://lark?attempt=" + login.mobile + "&lark=cancelled");
                else if (asksForAccount) link.onUseAnotherAccount();
                else onBack();
              }}
            >
              {choice || conflict
                ? "Cancel"
                : mismatch || enteringAddress
                  ? "Back"
                  : asksForAccount
                    ? "Use another account"
                    : "Other ways to sign in"}
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}
