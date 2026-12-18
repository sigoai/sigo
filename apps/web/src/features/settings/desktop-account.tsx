import { useState } from "react";

import { Button, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { PlaceholderUserIcon } from "../account/account-chrome.tsx";
import type { DesktopAccountState } from "../host/host-bridge.ts";
import { useDesktopBridge } from "../host/use-host-bridge.ts";
import { DesktopServerRow } from "./desktop-server-row.tsx";

// Signed-out Account and devices view (DeskDevices board `account` axis, decision 0080):
// centered placeholder avatar + "Not Signed In", one Account section with a single Sign in entry
// (provider is chosen on the login page in the system browser) and a Server row underneath. While the server
// address form is open, its Continue is the one primary action and Sign in steps back to secondary (decision 0143).
// Account credentials stay in the main process; this component only displays state and triggers IPC actions.

export function linkText(state: Extract<DesktopAccountState, { kind: "signed_in" }>) {
  switch (state.link) {
    case "linked":
      return "This computer now appears on all your devices.";
    case "quota_reached":
      return `Your account has reached its computer limit (${state.quota ?? "?"} / ${state.quota ?? "?"}). This computer was not linked. Phones and browsers don't use up a slot.`;
    case "environment_taken":
      return state.linkedTo
        ? `This computer is linked to ${state.linkedTo}. Sign in as ${state.linkedTo}, or remove it from that account's My computers, then sign in again.`
        : "This computer is linked to another account. Remove it from that account's My computers, then sign in again.";
    case "key_changed":
      return "Your account still has an old record of this computer. Remove it from My computers below, and this computer links again.";
    case "failed":
      return "This computer is not linked to your account yet: could not reach the account service.";
  }
}

function signInFailureDetail(failed: "sign_in_failed" | "service_unreachable"): string {
  return failed === "service_unreachable"
    ? "Could not reach the account service. Check your connection, then try again."
    : "The browser did not return to Sigo. Check your connection, then try again.";
}

/** Signed-out / signing-in / unconfigured Account view covering all DeskDevices phases plus local-only self-hosted setup. */
export function DesktopSignIn({
  state,
}: {
  state: Extract<DesktopAccountState, { kind: "unavailable" | "signed_out" | "signing_in" }>;
}) {
  const desktop = useDesktopBridge();
  const unavailable = state.kind === "unavailable";
  const signingIn = state.kind === "signing_in";
  const failed = state.kind === "signed_out" ? state.failed : undefined;
  const linked = state.kind === "signed_out" ? state.linked : undefined;
  const [serverFormOpen, setServerFormOpen] = useState(false);

  const rowLabel = signingIn ? (
    "Finish signing in in your browser"
  ) : failed ? (
    <span className="text-danger">Sign-in did not finish</span>
  ) : (
    "Get started"
  );

  const rowBody = unavailable
    ? "No account service configured. Choose a self-hosted server to sign in."
    : signingIn
      ? "Sigo opened your browser. Come back here when you are done."
      : failed
        ? signInFailureDetail(failed)
        : "Use Bots and reach your computers from any device. Terminals here work without an account.";

  const rowDescription = linked ? (
    <span className="flex flex-col gap-1">
      <span className="text-fg-subtle">{rowBody}</span>
      <span className="text-fg-muted">
        Already linked to {linked.accountName ?? "an account"} with{" "}
        <code className="font-mono text-fg">sigo computer link</code>. Sign in to manage it here.
      </span>
    </span>
  ) : (
    <span className="text-fg-subtle">{rowBody}</span>
  );

  return (
    <>
      <section aria-label="Not signed in" className="flex flex-col items-center gap-2.5 pt-5">
        <span
          aria-hidden="true"
          className="grid size-14 place-items-center rounded-capsule bg-fill-strong text-fg-muted"
        >
          <PlaceholderUserIcon size={26} strokeWidth={1.2} />
        </span>
        <h2 className="m-0 text-body-lg font-semibold">Not Signed In</h2>
      </section>
      <SettingsSection title="Account">
        <SettingsGroup>
          <SettingsRow label={rowLabel} description={rowDescription}>
            {signingIn ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="small"
                  className="text-fg-muted"
                  onClick={() => void desktop?.cancelSignIn()}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="small"
                  onClick={() => void desktop?.openBrowserAgain()}
                >
                  Open browser again
                </Button>
              </>
            ) : unavailable ? null : (
              <Button
                type="button"
                variant={serverFormOpen ? "secondary" : "accent"}
                size="small"
                onClick={() => void desktop?.signIn()}
              >
                {failed ? "Try again" : "Sign in"}
              </Button>
            )}
          </SettingsRow>
          <DesktopServerRow
            server={unavailable ? undefined : state.server}
            official={unavailable ? false : state.official}
            signingIn={signingIn}
            expanded={serverFormOpen}
            onExpandedChange={setServerFormOpen}
          />
        </SettingsGroup>
      </SettingsSection>
    </>
  );
}
