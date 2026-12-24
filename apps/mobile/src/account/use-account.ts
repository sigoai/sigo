import type { AccountProvider } from "@sigo/accounts/contract";
import {
  accountProbeQueryOptions,
  accountQueryKeys,
  accountSessionQueryOptions,
  clearServiceAccountQueries,
  useEndAccountSession,
  useRefreshAccountSession,
  type MobileAccountState,
} from "@sigo/accounts/headless";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { endMobileTrust, forgetDevices } from "../environment/sign-out-trust.ts";
import { forgetGatewayInstallation } from "../push-credential.ts";
import { unregisterAccountPush } from "../push-notifications.ts";
import { authorizeMobileService, clearMobileService } from "../security/access-scopes.ts";
import { lastSignInProviderStore } from "../storage/preferences-storage.ts";
import { accountApi, type ServiceProbe } from "./account-api.ts";
import { deleteAccount, readBearer, signIn, signInWithApple, signOut } from "./account-client.ts";

export type ServiceProblem = Extract<ServiceProbe, { ok: false }>;

export type AccountState = MobileAccountState | { kind: "loading" };

/** Local account session: read, sign in (system browser), and sign out. */
export function useAccount(service: URL) {
  const queryClient = useQueryClient();
  const api = accountApi(service);
  const session = useQuery(
    accountSessionQueryOptions(service.origin, (signal) => api.readSession(signal)),
  );
  const probe = useQuery(
    accountProbeQueryOptions(service.origin, (signal) => api.probe(signal), session.data === null),
  );
  const user = session.data?.user;
  const state: AccountState = user
    ? { kind: "signed_in", name: user.name, email: user.email }
    : session.isError || probe.isError
      ? { kind: "unavailable", problem: { ok: false, reason: "unreachable" } }
      : (probe.data ?? { kind: "loading" });

  const [signingIn, setSigningIn] = useState<AccountProvider>();
  const [signInFailed, setSignInFailed] = useState(false);
  const [accountDeleted, setAccountDeleted] = useState(false);

  const reload = useRefreshAccountSession(service.origin);

  async function startSignIn(provider: AccountProvider) {
    if (signingIn) return;
    setSigningIn(provider);
    setSignInFailed(false);
    setAccountDeleted(false);
    try {
      const previous = await readBearer(service);
      // On iOS, Apple uses the native authorization sheet (idToken); other providers use the system browser.
      const signedIn =
        provider === "apple" ? await signInWithApple(service) : await signIn(service, provider);
      setSignInFailed(!signedIn);
      if (signedIn) {
        if (previous && previous !== (await readBearer(service)))
          await clearMobileService(service.origin);
        lastSignInProviderStore.setState({
          ...lastSignInProviderStore.getState(),
          [service.origin]: provider,
        });
        await authorizeMobileService(service.origin);
        await clearServiceAccountQueries(queryClient, service.origin);
        reload();
      }
    } catch (error) {
      // System browser, Apple sheet, or account service failure (all Error instances): show sign-in incomplete and let the user retry.
      if (!(error instanceof Error)) throw error;
      setSignInFailed(true);
    } finally {
      setSigningIn(undefined);
    }
  }

  /** The last computer list on screen. */
  const knownComputers = () =>
    queryClient.getQueryData<Awaited<ReturnType<typeof api.readEnvironments>>>(
      accountQueryKeys.environments(service.origin),
    )?.environments ?? [];

  const endSession = useEndAccountSession(service.origin, async () => {
    // A self-hosted sign-out also revokes the push credential on the official gateway (SIGO-83).
    const known = knownComputers();
    await unregisterAccountPush(service);
    await forgetGatewayInstallation(service);
    const trust = await endMobileTrust(service, known);
    await signOut(service);
    await clearMobileService(service.origin);
    await trust.deleteKeys();
    return trust.unreached;
  });

  const removeAccount = useEndAccountSession(
    service.origin,
    async () => {
      const known = knownComputers();
      await deleteAccount(service);
      const cleanup = clearMobileService(service.origin);
      await forgetGatewayInstallation(service);
      await cleanup;
      await forgetDevices(
        service.origin,
        known.map(({ id }) => id),
      ).catch(() => {
        // The account is gone already; a key left behind opens nothing without one.
      });
    },
    () => setAccountDeleted(true),
  );

  return {
    state,
    /** The session or the server is being checked, including again after a failure. */
    checking: session.isFetching || probe.isFetching,
    accountDeleted,
    deleteAccount: () => removeAccount.mutateAsync(),
    signingIn,
    signInFailed,
    signIn: startSignIn,
    /** Resolves with the computers that could not be told and may still list this phone. */
    signOut: () => endSession.mutateAsync(undefined, { onError: reload }),
    reload,
  };
}
