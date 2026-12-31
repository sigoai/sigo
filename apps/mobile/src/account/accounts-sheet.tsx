import type { AccountProvider } from "@sigo/accounts/contract";
import { accountProbeQueryOptions } from "@sigo/accounts/headless";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, PersonMark, Sheet, Spinner, type SheetController } from "../ui/index.ts";
import { accountApi } from "./account-api.ts";
import { useLarkAddress } from "./lark-address.tsx";
import type { AccountUser, ParkedAccount } from "./parked-accounts.ts";
import { notSignedIn } from "./sign-in-problem.ts";
import { SignInWays } from "./sign-in-ways.tsx";
import {
  dropSession,
  signInNextAccount,
  staysSignedIn,
  type NextAccount,
} from "./switch-account.ts";

// The accounts of this phone (board IOSAccounts, decision 0243). A tap on one switches to it; adding one keeps the one in
// use signed in.

/** The accounts, and what can be done with them. */
export interface AccountsActions {
  /** The one in use. Undefined on the sign-in page. */
  readonly user: AccountUser | undefined;
  readonly others: readonly ParkedAccount[];
  readonly onSwitch: (next: NextAccount) => void;
  /** Scans `Add phone` on a computer of another account. */
  readonly onScan: () => void;
}

/** Resolves with what was chosen, to run once the sheet has left. */
export type AccountsController = SheetController<() => void>;

export function AccountsSheet({
  controller,
  ...props
}: AccountsActions & { readonly controller: AccountsController; readonly service: URL }) {
  return (
    <Sheet controller={controller} testID="accounts-sheet">
      <AccountsBody
        {...props}
        onSwitch={(next) => controller.confirm(() => props.onSwitch(next))}
        onScan={() => controller.confirm(props.onScan)}
        onClose={controller.cancel}
      />
    </Sheet>
  );
}

export function AccountsBody({
  service,
  user,
  others,
  onSwitch,
  onScan,
  onClose,
}: AccountsActions & { readonly service: URL; readonly onClose: () => void }) {
  const colors = useThemeColors();
  /** Why somebody signs in here: another account, or one of the list whose session has ended. */
  const [adding, setAdding] = useState<{ readonly ended?: string }>();
  if (adding)
    return (
      <View className="px-[20px] pb-[8px] pt-[20px]">
        <Head title="Add account" onClose={onClose} />
        <Text className="pb-[20px] text-body text-fg-muted">
          {adding.ended !== undefined && `${adding.ended} has to sign in again. `}
          {user && `${user.name} stays signed in.`}
        </Text>
        <AddWays service={service} user={user} onSwitch={onSwitch} onScan={onScan} />
      </View>
    );

  async function choose(next: ParkedAccount) {
    // A store that cannot be read now is no reason to sign in again: switching then says that it failed.
    const signedIn = await staysSignedIn(service, next.id).catch(() => true);
    if (signedIn) onSwitch(next);
    else setAdding({ ended: next.name });
  }
  return (
    <View className="px-[14px] pt-[20px]">
      <View className="pb-[6px] pl-[6px]">
        <Head title="Accounts" onClose={onClose} />
      </View>
      {user && <AccountRow account={user} current onPress={onClose} />}
      {others.map((account) => (
        <AccountRow key={account.id} account={account} onPress={() => void choose(account)} />
      ))}
      {user && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setAdding({})}
          className={ROW}
          testID="account-add"
        >
          <View className="size-[48px] items-center justify-center">
            <Icon accessible={false} name="add" size={22} color={colors.fg} />
          </View>
          <Text className="flex-1 text-title text-fg">Add account</Text>
        </Pressable>
      )}
    </View>
  );
}

const ROW =
  "min-h-[68px] flex-row items-center gap-[14px] rounded-[22px] pl-[6px] pr-[8px] active:bg-fill-regular";

function Head({ title, onClose }: { readonly title: string; readonly onClose: () => void }) {
  const colors = useThemeColors();
  return (
    <View className="flex-row items-center gap-[12px]">
      <Text accessibilityRole="header" className="min-w-0 flex-1 text-headline font-bold text-fg">
        {title}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={onClose}
        className="size-[44px] items-center justify-center rounded-full bg-fill-strong active:bg-fill-regular"
        testID="accounts-close"
      >
        <Icon accessible={false} name="close" size={18} color={colors.fgMuted} />
      </Pressable>
    </View>
  );
}

function AccountRow({
  account,
  current = false,
  onPress,
}: {
  readonly account: AccountUser;
  readonly current?: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${account.name}, ${account.email}`}
      accessibilityState={{ selected: current }}
      onPress={onPress}
      className={ROW}
      testID={`account-${account.id}`}
    >
      <PersonMark name={account.name} size={48} />
      <View className="min-w-0 flex-1 py-[8px]">
        <Text numberOfLines={1} className="text-title font-semibold text-fg">
          {account.name}
        </Text>
        <Text numberOfLines={1} className="text-body text-fg-muted">
          {account.email}
        </Text>
      </View>
      {current && <Icon accessible={false} name="checkmark" size={20} color={colors.fg} />}
    </Pressable>
  );
}

function AddWays({
  service,
  user,
  onSwitch,
  onScan,
}: Pick<AccountsActions, "user" | "onSwitch" | "onScan"> & { readonly service: URL }) {
  const [signingIn, setSigningIn] = useState<AccountProvider>();
  const [problem, setProblem] = useState<string>();
  const probe = useQuery(
    accountProbeQueryOptions(service.origin, (signal) => accountApi(service).probe(signal), true),
  );

  const lark = useLarkAddress(service, (next) => {
    if (next.id !== user?.id) onSwitch(next);
    else {
      if (next.session) dropSession(service, next.session);
      setProblem(`${user.name} is the account that is in use. Choose another one.`);
    }
  });

  async function signIn(provider: AccountProvider) {
    setSigningIn(provider);
    setProblem(undefined);
    let next: Awaited<ReturnType<typeof signInNextAccount>>;
    try {
      next = await signInNextAccount(service, provider);
    } catch (error) {
      // The browser, Apple's sheet or the Service: whatever it was, the account in use is as it was.
      setSigningIn(undefined);
      setProblem(notSignedIn(provider, error));
      return;
    }
    setSigningIn(undefined);
    if (!next) setProblem(notSignedIn(provider));
    else if (next.id === user?.id) {
      dropSession(service, next.session);
      setProblem(`${user.name} is the account that is in use. Choose another one.`);
    } else onSwitch(next);
  }

  if (probe.isPending)
    return (
      <View className="h-[108px] items-center justify-center">
        <Spinner tone="neutral" accessibilityLabel="Loading the ways to sign in" />
      </View>
    );
  const canUseLark = probe.data?.kind === "signed_out" && probe.data.lark;
  return (
    <>
      <SignInWays
        onLark={canUseLark ? () => void lark.open() : undefined}
        service={service}
        providers={probe.data?.kind === "signed_out" ? probe.data.providers : []}
        signingIn={signingIn}
        problem={
          probe.data?.kind === "signed_out"
            ? problem
            : "Sigo could not be reached. Check your network and try again."
        }
        onSignIn={(provider) => void signIn(provider)}
        onScan={onScan}
      />
      {canUseLark && lark.view}
    </>
  );
}
