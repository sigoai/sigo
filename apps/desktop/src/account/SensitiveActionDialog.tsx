import { type Accessor, Text, View } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

export interface SensitiveActionDialogProps {
  readonly account: Accessor<AccountSnapshot>;
}

/**
 * Native confirmation sheet for `SESSION_ONLY` sensitive account operations (ADR-0087 section 5).
 *
 * Displays the exact operation title, target object, and message constructed by Rust before
 * allowing `sigo-account-client` to call the Service with the Keychain session credential.
 */
export function SensitiveActionDialog(props: SensitiveActionDialogProps) {
  return (
    <View testID="desktop-sensitive-action-container">
      {() => {
        const snap = props.account();
        if (!snap.hasPendingConfirmation) {
          return null;
        }
        const confirmId = snap.confirmId;
        return (
          <View
            testID="desktop-sensitive-action-dialog"
            role="dialog"
            class="flex flex-col gap-3 rounded-lg p-4"
          >
            <Text testID="desktop-sensitive-action-title" class="font-semibold">
              {snap.confirmTitle}
            </Text>
            <Text testID="desktop-sensitive-action-message">{snap.confirmMessage}</Text>
            <View class="flex flex-row gap-2">
              <View
                testID="desktop-sensitive-action-cancel"
                role="button"
                class="rounded-md px-3 py-2"
                onPress={() => {
                  void SigoAccount.resolveConfirmation(confirmId, false);
                }}
              >
                <Text>{snap.confirmCancelLabel || "Cancel"}</Text>
              </View>
              <View
                testID="desktop-sensitive-action-confirm"
                role="button"
                class="rounded-md px-3 py-2"
                onPress={() => {
                  void SigoAccount.resolveConfirmation(confirmId, true);
                }}
              >
                <Text>{snap.confirmLabel || "Confirm"}</Text>
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
