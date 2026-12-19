import { type Accessor, computed, Text, View } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import { accountVisualTokens } from "./account-tokens.ts";

export interface SensitiveActionDialogProps {
  readonly account: Accessor<AccountSnapshot>;
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
}

/**
 * Native confirmation sheet for `SESSION_ONLY` sensitive account operations (ADR-0087 section 5).
 *
 * Displays the exact operation title, target object, and message constructed by Rust before
 * allowing `sigo-account-client` to call the Service with the Keychain session credential.
 */
export function SensitiveActionDialog(props: SensitiveActionDialogProps) {
  const tokens = computed(() => {
    const scheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return accountVisualTokens(scheme ?? "dark");
  });

  return (
    <View testID="desktop-sensitive-action-container">
      {() => {
        const snap = props.account();
        if (!snap.hasPendingConfirmation) {
          return null;
        }
        const t = tokens();
        const confirmId = snap.confirmId;
        return (
          <View
            testID="desktop-sensitive-action-dialog"
            role="dialog"
            class="flex flex-col gap-3 rounded-lg p-4"
            style={{
              backgroundColor: t.surfaceModal,
              borderColor: t.lineHair,
              borderWidth: 1,
            }}
          >
            <Text
              testID="desktop-sensitive-action-title"
              class="font-semibold"
              style={{ color: t.fg }}
            >
              {snap.confirmTitle}
            </Text>
            <Text testID="desktop-sensitive-action-message" style={{ color: t.fgMuted }}>
              {snap.confirmMessage}
            </Text>
            <View class="flex flex-row gap-2">
              <View
                testID="desktop-sensitive-action-cancel"
                role="button"
                class="rounded-md px-3 py-2"
                style={{ backgroundColor: t.fillRegular }}
                onPress={() => {
                  void SigoAccount.resolveConfirmation(confirmId, false);
                }}
              >
                <Text style={{ color: t.fg }}>{snap.confirmCancelLabel || "Cancel"}</Text>
              </View>
              <View
                testID="desktop-sensitive-action-confirm"
                role="button"
                class="rounded-md px-3 py-2"
                style={{ backgroundColor: t.fillSelected }}
                onPress={() => {
                  void SigoAccount.resolveConfirmation(confirmId, true);
                }}
              >
                <Text style={{ color: t.fg }}>{snap.confirmLabel || "Confirm"}</Text>
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
