import type { AccountProvider } from "@sigo/accounts/contract";
import { useStore } from "@sigo/state/react";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import { lastSignInProviderStore } from "../storage/preferences-storage.ts";
import { Button, EmptyArt, FormScrollView } from "../ui/index.ts";
import { isOfficial } from "./service-choice.ts";
import { QuietButton, serviceProblemText, ServiceSwitch } from "./service-switch.tsx";
import { PROVIDER_LABELS } from "./sign-in-problem.ts";
import { SignInWays } from "./sign-in-ways.tsx";
import type { ServiceProblem } from "./use-account.ts";

/** The dots of Sigo, what the page says, and what can be done at the foot. */
function FirstPage({
  title,
  text,
  children,
}: {
  readonly title: string;
  readonly text: string;
  readonly children: ReactNode;
}) {
  return (
    <FormScrollView className="flex-1 bg-surface-canvas" contentContainerClassName="grow">
      <View className="grow items-center overflow-hidden" style={styles.art}>
        <View style={styles.mark}>
          <EmptyArt shape="mark" size={ART} />
        </View>
      </View>
      {/* The shell keeps the page above the home indicator while nobody is signed in. As wide as on a phone, also on an
          iPad. */}
      <View className="w-full max-w-[420px] self-center px-[20px] pb-[8px]">
        <Text
          accessibilityRole="header"
          lineBreakStrategyIOS="push-out"
          className="mx-auto max-w-[280px] text-center text-display-sm font-bold text-fg"
        >
          {title}
        </Text>
        <Text
          lineBreakStrategyIOS="push-out"
          className="mx-auto max-w-[320px] pb-[24px] pt-[10px] text-center text-title text-fg-muted"
        >
          {text}
        </Text>
        {children}
      </View>
    </FormScrollView>
  );
}

function unreachable(service: URL): string {
  return `${isOfficial(service) ? "Sigo" : service.host} cannot be reached`;
}

/** Someone is signed in, and the server cannot say so now. */
export function UnreachableScreen({
  service,
  onRetry,
  onChangeService,
}: {
  readonly service: URL;
  readonly onRetry: () => void;
  readonly onChangeService: (service: URL) => boolean;
}) {
  return (
    <FirstPage
      title={unreachable(service)}
      text={"Check your connection.\nYou are still signed in."}
    >
      <Button full onPress={onRetry} testID="service-retry">
        Try again
      </Button>
      <ServiceSwitch service={service} onChange={onChangeService} />
    </FirstPage>
  );
}

/** Signing in (board IOSStateEmpty, decision 0243): what Sigo is for, and the ways in. */
export function WelcomeScreen({
  service,
  providers,
  serviceProblem,
  signingIn,
  signInProblem,
  accountDeleted,
  onSignIn,
  onLark,
  onSwitchAccount,
  onChangeService,
  onScan,
}: {
  readonly service: URL;
  readonly providers: readonly AccountProvider[];
  readonly serviceProblem?: ServiceProblem | undefined;
  readonly signingIn: AccountProvider | undefined;
  readonly signInProblem: string | undefined;
  readonly accountDeleted: boolean;
  readonly onLark?: (() => void) | undefined;
  readonly onSignIn: (provider: AccountProvider) => void;
  /** Only while this phone has other accounts. */
  readonly onSwitchAccount?: (() => void) | undefined;
  readonly onChangeService: (service: URL) => boolean;
  /** Scans `Add phone` on a computer, which signs in and connects in one step. */
  readonly onScan: () => void;
}) {
  const official = isOfficial(service);
  const last = useStore(lastSignInProviderStore, (providersUsed) => providersUsed[service.origin]);
  function problem(): string | undefined {
    if (signInProblem) return signInProblem;
    if (serviceProblem?.reason === "unreachable")
      return `${unreachable(service)}. Check your connection.`;
    return serviceProblem && serviceProblemText(serviceProblem);
  }
  return (
    <FirstPage
      title="Your agents work while you are out"
      text={
        official
          ? "They run on your own computers and ask you here when they need a decision."
          : "To sign in to this server, open Add phone on a computer that is signed in to it, then scan the code."
      }
    >
      <SignInWays
        service={service}
        providers={providers}
        signingIn={signingIn}
        notice={
          accountDeleted
            ? "Account deleted."
            : official && last
              ? `You used ${PROVIDER_LABELS[last]} last time`
              : undefined
        }
        problem={problem()}
        onSignIn={onSignIn}
        onLark={onLark}
        onScan={onScan}
      />
      {onSwitchAccount && (
        <QuietButton label="Switch account…" onPress={onSwitchAccount} testID="switch-account" />
      )}
      <ServiceSwitch service={service} onChange={onChangeService} />
    </FirstPage>
  );
}

/** The dots run out at the sides of the page. */
const ART = 480;
const styles = StyleSheet.create({
  // On a low screen the page scrolls before the picture gets smaller than its middle.
  art: { minHeight: 240 },
  // Its middle stands a little above the middle of the room it has.
  mark: { position: "absolute", top: "50%", marginTop: -ART / 2 - 10 },
});
