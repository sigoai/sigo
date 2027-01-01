import type { AccountProvider } from "@sigo/accounts/contract";
import { onlineManager } from "@tanstack/react-query";
// oxlint-disable-next-line sigo/state -- the connection belongs to Query, whose manager is not a Sigo store
import { useSyncExternalStore } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, ConnectorMark, GoogleMark } from "../ui/index.ts";
import { isOfficial } from "./service-choice.ts";
import { PROVIDER_LABELS } from "./sign-in-problem.ts";

// The ways to sign in, on the sign-in page and in the sheet that adds an account (boards IOSStateEmpty and IOSAccounts,
// decision 0267): the code of a computer first, since it signs in and connects in one step, then Apple, GitHub and
// Google by their marks. Apple wants its own mark as large as the others and in the color of the text.

const APPLE =
  "M16.37 12.6c-.02-2.3 1.88-3.4 1.97-3.46-1.07-1.57-2.74-1.78-3.33-1.8-1.42-.14-2.77.83-3.49.83-.72 0-1.83-.81-3.01-.79-1.55.02-2.98.9-3.78 2.29-1.61 2.8-.41 6.94 1.16 9.21.77 1.11 1.68 2.36 2.88 2.31 1.16-.05 1.59-.75 2.99-.75 1.4 0 1.79.75 3.01.72 1.24-.02 2.03-1.13 2.79-2.25.88-1.29 1.24-2.53 1.26-2.6-.03-.01-2.42-.93-2.45-3.71zM14.08 5.85c.64-.77 1.07-1.85.95-2.92-.92.04-2.03.61-2.69 1.38-.59.68-1.11 1.77-.97 2.82 1.03.08 2.07-.52 2.71-1.28z";

function ProviderMark({ provider }: { readonly provider: AccountProvider }) {
  const colors = useThemeColors();
  if (provider === "google") return <GoogleMark size={20} />;
  if (provider === "github") return <ConnectorMark mark="github" size={20} />;
  return (
    <Svg accessible={false} width={24} height={24} viewBox="0 0 24 24">
      <Path d={APPLE} fill={colors.fg} />
    </Svg>
  );
}

const ORDER: readonly AccountProvider[] = ["apple", "github", "google"];

export function SignInWays({
  service,
  providers,
  signingIn,
  notice,
  problem,
  onSignIn,
  onLark,
  onScan,
}: {
  readonly service: URL;
  readonly providers: readonly AccountProvider[];
  readonly signingIn: AccountProvider | undefined;
  /** What to know before choosing one. */
  readonly notice?: string | undefined;
  /** What went wrong the last time. */
  readonly problem?: string | undefined;
  readonly onSignIn: (provider: AccountProvider) => void;
  readonly onLark?: (() => void) | undefined;
  readonly onScan: () => void;
}) {
  const online = useSyncExternalStore(
    (changed) => onlineManager.subscribe(changed),
    () => onlineManager.isOnline(),
  );
  const official = isOfficial(service);
  // Only Sigo's own Service signs in with a provider. The app makes the nonce of Apple, so its token sent to another
  // Service could be used against the official one, and `sigo://auth` does not say which Service issued a session.
  const marks = official
    ? ORDER.filter(
        (provider) =>
          providers.includes(provider) && (provider !== "apple" || Platform.OS === "ios"),
      )
    : [];
  const waits = !online || signingIn !== undefined;
  const wrong = online
    ? (problem ??
      (official && !onLark && marks.length === 0
        ? "This server has no way to sign in. Scan the code of a computer that is signed in."
        : undefined))
    : "No internet connection. Sigo needs one to sign you in.";
  return (
    <View className="gap-[8px]">
      {(wrong ?? notice) !== undefined && (
        <Text
          accessibilityRole={wrong === undefined ? undefined : "alert"}
          className={`pb-[6px] text-center text-body ${wrong === undefined ? "text-fg-muted" : "text-danger"}`}
          testID={wrong === undefined ? "sign-in-notice" : "sign-in-problem"}
        >
          {wrong ?? notice}
        </Text>
      )}
      <Button
        full
        variant="primary"
        leftIcon="qr-code-outline"
        disabled={waits}
        onPress={onScan}
        testID="scan-computer-code"
      >
        Scan to connect
      </Button>
      {marks.length > 0 && (
        <>
          <Text className="pb-[4px] pt-[14px] text-center text-body text-fg-muted">
            {signingIn === undefined
              ? "or sign in"
              : `Signing in with ${PROVIDER_LABELS[signingIn]}…`}
          </Text>
          <View className="flex-row gap-[8px]">
            {marks.map((provider) => (
              <View
                key={provider}
                className="flex-1"
                style={waits && signingIn !== provider && styles.waits}
              >
                <Button
                  full
                  variant="secondary"
                  loading={signingIn === provider}
                  accessibilityLabel={`Continue with ${PROVIDER_LABELS[provider]}`}
                  onPress={() => {
                    if (!waits) onSignIn(provider);
                  }}
                  testID={`sign-in-${provider}`}
                >
                  {signingIn === provider ? undefined : (
                    <View>
                      <ProviderMark provider={provider} />
                    </View>
                  )}
                </Button>
              </View>
            ))}
          </View>
        </>
      )}
      {onLark && (
        <Button full variant="secondary" disabled={waits} onPress={onLark} testID="sign-in-lark">
          Continue with Lark
        </Button>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ waits: { opacity: 0.45 } });
