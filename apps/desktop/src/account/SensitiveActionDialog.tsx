import { type Accessor, effect, Text, View } from "nsh";
import { focusedWindow, Window } from "nsh/desktop";
import { type AccountSnapshot, SigoAccount, SigoShell } from "sigo-native";

import { confirmAlert } from "../ui/index.ts";

export interface SensitiveActionDialogProps {
  readonly account: Accessor<AccountSnapshot>;
  readonly active: Accessor<boolean>;
}

/**
 * Native confirmation sheet for `SESSION_ONLY` sensitive account operations (ADR-0087 section 5,
 * `DF-05`, `SIGO-1119`).
 *
 * In interactive builds, presents a real macOS `NSAlert` sheet via `AlertDialog.show`
 * (`confirmAlert`). In automation builds (`SigoShell.automationEnabled()`), retains the inline
 * fallback view so `DF-05` probes can inspect and answer confirmation prompts deterministically.
 */
export function SensitiveActionPresenter(props: {
  readonly account: Accessor<AccountSnapshot>;
  readonly onTargetWindow: (id: string) => void;
}) {
  let presentedConfirmId = 0;
  effect(() => {
    const snap = props.account();
    if (!snap.hasPendingConfirmation) {
      presentedConfirmId = 0;
      return;
    }
    if (snap.confirmId === presentedConfirmId) return;
    presentedConfirmId = snap.confirmId;
    props.onTargetWindow(focusedWindow()?.id ?? Window.get("settings")?.id ?? "main");
    if (SigoShell.automationEnabled()) return;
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
  return null;
}

/** In automation builds, display the confirmation in the window selected by the presenter. */
export function SensitiveActionDialog(props: SensitiveActionDialogProps) {
  return (
    <View
      class="absolute inset-0 z-40 items-center justify-center"
      style={{ pointerEvents: "box-none" }}
    >
      {() => {
        const snap = props.account();
        if (!props.active() || !snap.hasPendingConfirmation || !SigoShell.automationEnabled()) {
          return null;
        }
        const confirmId = snap.confirmId;
        return (
          <View
            testID="desktop-sensitive-action-dialog"
            role="dialog"
            class="flex flex-col gap-3 rounded-lg border border-line-hair bg-surface-modal p-4"
          >
            <Text testID="desktop-sensitive-action-title" class="font-semibold text-fg">
              {snap.confirmTitle}
            </Text>
            <Text testID="desktop-sensitive-action-message" class="text-fg-muted">
              {snap.confirmMessage}
            </Text>
            <View class="flex flex-row gap-2">
              <View
                testID="desktop-sensitive-action-cancel"
                role="button"
                class="rounded-md bg-fill-regular px-3 py-2"
                onPress={() => {
                  void SigoAccount.resolveConfirmation(confirmId, false);
                }}
              >
                <Text class="text-fg">{snap.confirmCancelLabel || "Cancel"}</Text>
              </View>
              <View
                testID="desktop-sensitive-action-confirm"
                role="button"
                class="rounded-md bg-fill-selected px-3 py-2"
                onPress={() => {
                  void SigoAccount.resolveConfirmation(confirmId, true);
                }}
              >
                <Text class="text-fg">{snap.confirmLabel || "Confirm"}</Text>
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
