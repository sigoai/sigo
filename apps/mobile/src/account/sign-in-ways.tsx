import type { AccountProvider } from "@sigo/accounts/contract";
import { onlineManager } from "@tanstack/react-query";
import * as AppleAuthentication from "expo-apple-authentication";
// oxlint-disable-next-line sigo/state -- the connection belongs to Query, whose manager is not a Sigo store
import { useSyncExternalStore } from "react";
import { Platform, Pressable, StyleSheet, Text, useColorScheme, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, ConnectorMark, GoogleMark, Icon } from "../ui/index.ts";
import { isOfficial } from "./service-choice.ts";

// The ways to sign in, on the sign-in page and in the sheet that adds an account (boards IOSStateEmpty and IOSAccounts,
// decision 0243): Apple, GitHub and Google, then the code of a computer.

export const PROVIDER_LABELS: Record<AccountProvider, string> = {
  github: "GitHub",
  google: "Google",
  apple: "Apple",
};

export function notSignedIn(provider: AccountProvider): string {
  return `${PROVIDER_LABELS[provider]} did not sign you in. Try again.`;
}

/** Apple's rules ask for the system button. It is native, so while it works a button that looks the same stands in. */
function AppleButton({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  const scheme = useColorScheme();
  if (busy)
    return (
      <Button full variant="primary" loading>
        Signing in…
      </Button>
    );
  const { AppleAuthenticationButtonStyle: Style, AppleAuthenticationButtonType: Type } =
    AppleAuthentication;
  return (
    <AppleAuthentication.AppleAuthenticationButton
      buttonType={Type.CONTINUE}
      buttonStyle={scheme === "dark" ? Style.WHITE : Style.BLACK}
      cornerRadius={BUTTON_HEIGHT / 2}
      style={styles.apple}
      onPress={onPress}
    />
  );
}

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
  const colors = useThemeColors();
  const online = useSyncExternalStore(
    (changed) => onlineManager.subscribe(changed),
    () => onlineManager.isOnline(),
  );
  const official = isOfficial(service);
  // Only Sigo's own Service signs in with a provider. The app makes the nonce of Apple, so its token sent to another
  // Service could be used against the official one, and `sigo://auth` does not say which Service issued a session.
  const apple = official && Platform.OS === "ios" && providers.includes("apple");
  const browser = official ? providers.filter((provider) => provider !== "apple") : [];
  const waits = !online || signingIn !== undefined;
  const wrong = online
    ? (problem ??
      (official && !apple && !onLark && browser.length === 0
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
      {apple && (
        <View
          pointerEvents={waits ? "none" : "auto"}
          accessibilityState={{ disabled: waits }}
          style={waits && signingIn !== "apple" && styles.waits}
        >
          <AppleButton busy={signingIn === "apple"} onPress={() => onSignIn("apple")} />
        </View>
      )}
      {browser.length > 0 && (
        <View className="flex-row gap-[8px]">
          {browser.map((provider) => (
            <View
              key={provider}
              className="flex-1"
              style={waits && signingIn !== provider && styles.waits}
            >
              <Button
                full
                variant="secondary"
                loading={waits && signingIn === provider}
                accessibilityLabel={`Continue with ${PROVIDER_LABELS[provider]}`}
                onPress={() => {
                  if (!waits) onSignIn(provider);
                }}
                testID={`sign-in-${provider}`}
              >
                <View className="flex-row items-center gap-[8px]">
                  {signingIn !== provider &&
                    (provider === "google" ? (
                      <GoogleMark />
                    ) : (
                      <ConnectorMark mark={provider} size={17} />
                    ))}
                  <Text className="text-title font-semibold text-fg">
                    {PROVIDER_LABELS[provider]}
                  </Text>
                </View>
              </Button>
            </View>
          ))}
        </View>
      )}
      {official && onLark && (
        <Button full variant="secondary" disabled={waits} onPress={onLark} testID="sign-in-lark">
          Continue with Lark
        </Button>
      )}
      {official ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: waits }}
          disabled={waits}
          onPress={onScan}
          className="flex-row items-center justify-center gap-[8px] active:opacity-60"
          style={[styles.scan, waits && styles.waits]}
          testID="scan-computer-code"
        >
          <Icon accessible={false} name="qr-code-outline" size={20} color={colors.fg} />
          <Text className="text-title font-medium text-fg">Scan code on computer</Text>
        </Pressable>
      ) : (
        <Button
          full
          variant="primary"
          leftIcon="qr-code-outline"
          disabled={!online}
          onPress={onScan}
          testID="scan-computer-code"
        >
          Scan code on computer
        </Button>
      )}
    </View>
  );
}

const BUTTON_HEIGHT = 50;
const styles = StyleSheet.create({
  apple: { height: BUTTON_HEIGHT, width: "100%" },
  scan: { minHeight: BUTTON_HEIGHT },
  waits: { opacity: 0.45 },
});
