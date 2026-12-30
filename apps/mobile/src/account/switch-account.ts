import { AccountApi } from "@sigo/accounts/client";
import type { AccountProvider } from "@sigo/accounts/contract";
import { accountQueryKeys, accountSessionQueryOptions } from "@sigo/accounts/headless";
import { queryKeys } from "@sigo/state/react";
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";

import { chooseSpace } from "../inbox/terminals-space-store.ts";
import { commitMobileServiceReplacement } from "../security/access-scopes.ts";
import { lastSignInProviderStore } from "../storage/preferences-storage.ts";
import { accountApi } from "./account-api.ts";
import {
  readStoredCookie,
  sessionCandidate,
  signInAside,
  type SessionCandidate,
} from "./account-client.ts";
import {
  forgetParked,
  parkAccount,
  parkedAccounts,
  parkedCookie,
  type AccountUser,
  type ParkedAccount,
} from "./parked-accounts.ts";

/** An account to go to: one that is kept on the phone, or one that signed in just now. */
export interface NextAccount extends AccountUser {
  readonly session?: SessionCandidate;
}

const NONE: readonly never[] = [];
// Host keys: closing a Service must not take them.
const parkedKey = (origin: string) => queryKeys.host("accounts", "parked", origin);
const SWITCH_KEY = queryKeys.host("accounts", "switch");

async function keptSession(service: URL, id: string): Promise<SessionCandidate | undefined> {
  return sessionCandidate(service, await parkedCookie(service, id));
}

/** False when the session of a kept account has ended on its own, so it has to sign in again. */
export async function staysSignedIn(service: URL, id: string): Promise<boolean> {
  return (await keptSession(service, id)) !== undefined;
}

/**
 * Puts another account in use; the one in use until now stays signed in on the phone. What the phone holds of that one
 * is erased as when it signs out (ADR-0054). Only its session and its device keys stay.
 */
export async function switchAccount(
  queries: QueryClient,
  { service, next }: { readonly service: URL; readonly next: NextAccount },
): Promise<void> {
  const { origin } = service;
  const session = next.session ?? (await keptSession(service, next.id));
  if (!session) throw new Error("The session of this account has ended.");
  const cookie = readStoredCookie(service);
  const current =
    cookie &&
    (await queries.fetchQuery(
      accountSessionQueryOptions(origin, (signal) => accountApi(service).readSession(signal)),
    ));
  if (cookie && current) await parkAccount(service, current.user, cookie);
  const finish = commitMobileServiceReplacement(origin, session.bearer, () =>
    session.activate(() => true),
  );
  chooseSpace();
  await finish();
  await queries.resetQueries({ queryKey: accountQueryKeys.session(origin), exact: true });
}

export function useSwitchAccount() {
  const queries = useQueryClient();
  const { mutateAsync } = useMutation({
    mutationKey: SWITCH_KEY,
    mutationFn: (to: Parameters<typeof switchAccount>[1]) => switchAccount(queries, to),
    retry: false,
    networkMode: "always",
  });
  return {
    switchTo: mutateAsync,
    /** Started here or elsewhere, such as by a notification. */
    switching: useIsMutating({ mutationKey: SWITCH_KEY }) > 0,
  };
}

/** The other accounts of this phone. `currentId` is the one in use, which leaves the list here once it is known. */
export function useParkedAccounts(
  { origin }: URL,
  currentId: string | undefined,
): readonly ParkedAccount[] {
  const queries = useQueryClient();
  const { data } = useQuery({
    queryKey: parkedKey(origin),
    queryFn: () => parkedAccounts(new URL(origin)),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    networkMode: "always",
  });
  useEffect(() => {
    if (currentId === undefined) return;
    void forgetParked(new URL(origin), currentId)
      .catch(() => {
        // It is not shown while it is in use, and goes the next time.
      })
      .then(() => queries.invalidateQueries({ queryKey: parkedKey(origin) }));
  }, [origin, currentId, queries]);
  return data?.filter(({ id }) => id !== currentId) ?? NONE;
}

export function rememberProvider(service: URL, provider: AccountProvider): void {
  lastSignInProviderStore.setState({
    ...lastSignInProviderStore.getState(),
    [service.origin]: provider,
  });
}

/** Signs in beside the account in use, which nothing here touches. Undefined when the person turned back. */
export async function signInNextAccount(
  service: URL,
  provider: AccountProvider,
): Promise<Required<NextAccount> | undefined> {
  const session = await signInAside(service, provider);
  if (!session) return undefined;
  const opened = await new AccountApi(service, {
    bearer: async () => session.bearer,
  }).readSession();
  if (!opened) return undefined;
  rememberProvider(service, provider);
  const { id, name, email } = opened.user;
  return { id, name, email, session };
}

/** Ends a second session of the account that is in use already. */
export function dropSession(service: URL, session: SessionCandidate): void {
  void new AccountApi(service, { bearer: async () => session.bearer })
    .signOut(AbortSignal.timeout(10_000))
    .catch(() => {
      // Nothing on this phone holds it, so it ends with its lifetime.
    });
}
