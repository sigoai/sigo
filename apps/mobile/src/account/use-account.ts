import type { AccountProvider } from "@sigo/accounts/contract";
import { useEffect, useState } from "react";

import { forgetRelayConnections } from "../environment/relay.ts";
import { forgetGatewayInstallation } from "../push-credential.ts";
import { accountApi, type ServiceProbe } from "./account-api.ts";
import { deleteAccount, signIn, signInWithApple, signOut } from "./account-client.ts";

export type ServiceProblem = Extract<ServiceProbe, { ok: false }>;

export type AccountState =
  | { kind: "loading" }
  /** Account service unreachable or misconfigured (not Sigo, URL mismatch, or no sign-in providers). */
  | { kind: "unavailable"; problem: ServiceProblem }
  | { kind: "signed_out"; providers: AccountProvider[] }
  | { kind: "signed_in"; name: string; email: string };

async function readAccountState(service: URL, signal: AbortSignal): Promise<AccountState> {
  const api = accountApi(service);
  const session = await api.readSession(signal);
  if (session) return { kind: "signed_in", name: session.user.name, email: session.user.email };
  const probe = await api.probe(signal);
  if (!probe.ok) return { kind: "unavailable", problem: probe };
  return { kind: "signed_out", providers: probe.metadata.providers };
}

/** Local account session: read, sign in (system browser), and sign out. */
export function useAccount(service: URL) {
  const [state, setState] = useState<AccountState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [signingIn, setSigningIn] = useState<AccountProvider>();
  const [signInFailed, setSignInFailed] = useState(false);
  const [accountDeleted, setAccountDeleted] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    readAccountState(service, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setState(next);
      },
      () => {
        if (!controller.signal.aborted)
          setState({ kind: "unavailable", problem: { ok: false, reason: "unreachable" } });
      },
    );
    return () => controller.abort();
  }, [attempt, service]);

  async function startSignIn(provider: AccountProvider) {
    if (signingIn) return;
    setSigningIn(provider);
    setSignInFailed(false);
    setAccountDeleted(false);
    try {
      // On iOS, Apple uses the native authorization sheet (idToken); other providers use the system browser.
      const signedIn =
        provider === "apple" ? await signInWithApple(service) : await signIn(service, provider);
      setSignInFailed(!signedIn);
      if (signedIn) setAttempt((value) => value + 1);
    } catch (error) {
      // System browser, Apple sheet, or account service failure (all Error instances): show sign-in incomplete and let the user retry.
      if (!(error instanceof Error)) throw error;
      setSignInFailed(true);
    } finally {
      setSigningIn(undefined);
    }
  }

  async function endSession() {
    try {
      // Signing out from a self-hosted service also revokes the push credential on the official gateway (SIGO-83).
      await forgetGatewayInstallation(service);
      await signOut(service);
    } finally {
      forgetRelayConnections();
      setAttempt((value) => value + 1);
    }
  }

  /** Deletes the account; throws on failure (StaleSessionError / AppleRevokeError / other) for UI feedback. */
  async function removeAccount() {
    await deleteAccount(service);
    await forgetGatewayInstallation(service);
    forgetRelayConnections();
    setAccountDeleted(true);
    setAttempt((value) => value + 1);
  }

  return {
    state,
    accountDeleted,
    deleteAccount: removeAccount,
    signingIn,
    signInFailed,
    signIn: startSignIn,
    signOut: endSession,
    reload: () => setAttempt((value) => value + 1),
  };
}
