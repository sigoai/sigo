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
import { queryKeys } from "@sigo/state/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { endMobileTrust, forgetDevices } from "../environment/sign-out-trust.ts";
import { forgetGatewayInstallation } from "../push-credential.ts";
import { unregisterAccountPush } from "../push-notifications.ts";
import { authorizeMobileService, clearMobileService } from "../security/access-scopes.ts";
import { accountApi, type ServiceProbe } from "./account-api.ts";
import { deleteAccount, readBearer, signIn, signOut } from "./account-client.ts";
import { restoreAccount } from "./kept-account.ts";
import { parkedAccounts, type ParkedAccount } from "./parked-accounts.ts";
import { isOfficial } from "./service-choice.ts";
import { notSignedIn } from "./sign-in-problem.ts";
import {
  rememberProvider,
  staysSignedIn,
  useParkedAccounts,
  useSwitchAccount,
  type NextAccount,
} from "./switch-account.ts";

export type ServiceProblem = Extract<ServiceProbe, { ok: false }>;

/** Signed out, `problem` says what is wrong with the server. The page to sign in stays all the same. */
export type AccountState =
  | Extract<MobileAccountState, { kind: "signed_in" }>
  | {
      kind: "signed_out";
      providers: readonly AccountProvider[];
      lark?: boolean;
      problem?: ServiceProblem;
    }
  | { kind: "unreachable" }
  | { kind: "loading" };

/** What Sigo's own server offers, for as long as it cannot be asked. */
const USUAL_PROVIDERS: readonly AccountProvider[] = ["apple", "github", "google"];
/** Without a connection Query does not even ask. */
const unanswered = (query: { readonly isError: boolean; readonly fetchStatus: string }) =>
  query.isError || query.fetchStatus === "paused";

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
  const kept = useQuery({
    // A host key: closing the Service must not take it, or what was kept would come back.
    queryKey: queryKeys.host("accounts", "kept", service.origin),
    queryFn: () => restoreAccount(queryClient, service.origin),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    networkMode: "always",
  });
  const user = session.data?.user;
  const others = useParkedAccounts(service, user?.id);
  const { switchTo, switching } = useSwitchAccount();

  const [signingIn, setSigningIn] = useState<AccountProvider>();
  const [signInProblem, setSignInProblem] = useState<string>();
  const [accountDeleted, setAccountDeleted] = useState(false);

  const reload = useRefreshAccountSession(service.origin);

  async function startSignIn(provider: AccountProvider) {
    if (signingIn) return;
    setSigningIn(provider);
    setSignInProblem(undefined);
    setAccountDeleted(false);
    try {
      const previous = await readBearer(service);
      const signedIn = await signIn(service, provider);
      if (!signedIn) setSignInProblem(notSignedIn(provider));
      if (signedIn) {
        if (previous && previous !== (await readBearer(service)))
          await clearMobileService(service.origin);
        rememberProvider(service, provider);
        await authorizeMobileService(service.origin);
        await clearServiceAccountQueries(queryClient, service.origin);
        reload();
      }
    } catch (error) {
      // System browser, Apple sheet, or account service failure (all Error instances): say what to do now.
      if (!(error instanceof Error)) throw error;
      setSignInProblem(notSignedIn(provider, error));
    } finally {
      setSigningIn(undefined);
    }
  }

  /** The last computer list on screen. */
  const knownComputers = () =>
    queryClient.getQueryData<Awaited<ReturnType<typeof api.readEnvironments>>>(
      accountQueryKeys.environments(service.origin),
    )?.environments ?? [];

  /** The accounts that stay on this phone when the one in use leaves it. */
  const staying = async () => (await parkedAccounts(service)).filter(({ id }) => id !== user?.id);

  /** The phone goes on with the account that was used last, when there is one that is still signed in. */
  async function goOn(accounts: readonly ParkedAccount[]) {
    for (const next of accounts) {
      if (!(await staysSignedIn(service, next.id))) continue;
      await switchTo({ service, next }).catch(() => {
        // Signing out went through. The sign-in page still offers the other accounts.
      });
      return;
    }
  }

  const endSession = useEndAccountSession(
    service.origin,
    async () => {
      const known = knownComputers();
      const kept = await staying();
      const keptComputers = kept.flatMap(({ environments }) => environments);
      await unregisterAccountPush(service);
      // A self-hosted sign-out also revokes the push credential on the official gateway (SIGO-83). All accounts of the
      // server share it.
      if (kept.length === 0) await forgetGatewayInstallation(service);
      const trust = await endMobileTrust(service, known, keptComputers);
      await signOut(service);
      await clearMobileService(service.origin);
      await trust.deleteKeys();
      return { unreached: trust.unreached, kept };
    },
    ({ kept }) => goOn(kept),
  );

  const removeAccount = useEndAccountSession(
    service.origin,
    async () => {
      const known = knownComputers();
      const kept = await staying();
      await deleteAccount(service);
      const cleanup = clearMobileService(service.origin);
      if (kept.length === 0) await forgetGatewayInstallation(service);
      await cleanup;
      await forgetDevices(
        service.origin,
        known.map(({ id }) => id),
        kept.flatMap(({ environments }) => environments),
      ).catch(() => {
        // The account is gone already; a key left behind opens nothing without one.
      });
      return kept;
    },
    async (kept) => {
      setAccountDeleted(kept.length === 0);
      await goOn(kept);
    },
  );

  const moving =
    switching || (others.length > 0 && (endSession.isPending || removeAccount.isPending));
  function currentState(): AccountState {
    if (user) return { kind: "signed_in", name: user.name, email: user.email };
    if (moving) return { kind: "loading" };
    if (session.data !== null)
      return { kind: unanswered(session) && !kept.isPending ? "unreachable" : "loading" };
    if (probe.data?.kind === "signed_out") return probe.data;
    const problem = probe.data?.problem;
    // Something else can answer in the place of Sigo's own server, such as the sign-in page of a Wi-Fi network.
    const inTheWay = problem?.reason === "not_sigo" && isOfficial(service);
    if (problem && problem.reason !== "unreachable" && !inTheWay)
      return { kind: "signed_out", providers: [], problem };
    // It is asked again when the app comes back to the front, and the page stays meanwhile.
    return problem || unanswered(probe) || probe.errorUpdateCount > 0
      ? {
          kind: "signed_out",
          providers: USUAL_PROVIDERS,
          problem: { ok: false, reason: "unreachable" },
        }
      : { kind: "loading" };
  }

  return {
    state: currentState(),
    /** The account in use, for the sheet of the accounts. */
    user,
    others,
    switchTo: (next: NextAccount) => switchTo({ service, next }),
    accountDeleted,
    deleteAccount: async () => void (await removeAccount.mutateAsync()),
    signingIn,
    /** Why the last sign-in did not work. */
    signInProblem,
    signIn: startSignIn,
    /** Resolves with the computers that could not be told and may still list this phone. */
    signOut: async () => (await endSession.mutateAsync(undefined, { onError: reload })).unreached,
    reload,
  };
}
