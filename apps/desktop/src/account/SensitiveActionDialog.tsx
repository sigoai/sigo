import { type Accessor, computed, effect, Text, View } from "nsh";
import { type AccountSnapshot, SigoAccount, SigoShell } from "sigo-native";

import { confirmAlert } from "../ui/index.ts";
import { accountVisualTokens } from "./account-tokens.ts";

export interface SensitiveActionDialogProps {
  readonly account: Accessor<AccountSnapshot>;
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
}

/**
 * Native confirmation sheet for `SESSION_ONLY` sensitive account operations (ADR-0087 section 5,
 * `DF-05`, `SIGO-1119`).
 *
 * In interactive builds, presents a real macOS `NSAlert` sheet via `AlertDialog.show`
 * (`confirmAlert`). In automation builds (`SigoShell.automationEnabled()`), retains the inline
 * fallback view so `DF-05` probes can inspect and answer confirmation prompts deterministically.
 */
export function SensitiveActionDialog(props: SensitiveActionDialogProps) {
  const tokens = computed(() => {
    const scheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return accountVisualTokens(scheme ?? "dark");
  });

  let presentedConfirmId = 0;
  effect(() => {
    const snap = props.account();
    if (!snap.hasPendingConfirmation) {
      presentedConfirmId = 0;
      return;
    }
    if (SigoShell.automationEnabled()) return;
    if (snap.confirmId === presentedConfirmId) return;
    presentedConfirmId = snap.confirmId;
    const id = snap.confirmId;
    void confirmAlert({
      title: snap.confirmTitle || "Confirm action",
      description: snap.confirmMessage,
      confirmLabel: snap.confirmLabel || "Confirm",
      cancelLabel: snap.confirmCancelLabel || "Cancel",
      destructive: snap.confirmDestructive,
    })
      .then((confirmed) => SigoAccount.resolveConfirmation(id, confirmed))
      .catch(() => {
        void SigoAccount.resolveConfirmation(id, false);
      });
  });

  return (
    <View testID="desktop-sensitive-action-container">
      {() => {
        const snap = props.account();
        if (!snap.hasPendingConfirmation || !SigoShell.automationEnabled()) {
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
