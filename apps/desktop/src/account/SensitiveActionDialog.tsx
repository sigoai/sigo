import { type Accessor, effect } from "nsh";
import { focusedWindow, Window } from "nsh/desktop";
import { type AccountSnapshot, SigoAccount, SigoShell } from "sigo-native";

import { confirmAlert, Dialog, DialogBody } from "../ui/index.ts";

export interface SensitiveActionDialogProps {
  readonly account: Accessor<AccountSnapshot>;
  readonly active: Accessor<boolean>;
}

/**
 * Native confirmation sheet for `SESSION_ONLY` sensitive account operations (ADR-0087 section 5,
 * `DF-05`, `SIGO-1119`).
 *
 * In interactive builds, presents a real macOS `NSAlert` sheet via `AlertDialog.show`
 * (`confirmAlert`). In automation builds (`SigoShell.automationEnabled()`), retains a Sigo
 * fallback view so `DF-05` probes can inspect and answer confirmation prompts deterministically.
 */
export function SensitiveActionPresenter(props: {
  readonly account: Accessor<AccountSnapshot>;
  readonly onTargetWindow: (id: string) => void;
}) {
  let presentedConfirmId = 0;
  effect(() => {
    const confirmation = props.account().confirmation;
    if (!confirmation.hasPendingConfirmation) {
      presentedConfirmId = 0;
      return;
    }
    if (confirmation.confirmId === presentedConfirmId) return;
    presentedConfirmId = confirmation.confirmId;
    props.onTargetWindow(focusedWindow()?.id ?? Window.get("settings")?.id ?? "main");
    if (SigoShell.automationEnabled()) return;
    const id = confirmation.confirmId;
    void confirmAlert({
      title: confirmation.confirmTitle || "Confirm action",
      description: confirmation.confirmMessage,
      confirmLabel: confirmation.confirmLabel || "Confirm",
      cancelLabel: confirmation.confirmCancelLabel || "Cancel",
      destructive: confirmation.confirmDestructive,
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
    <>
      {() => {
        const confirmation = props.account().confirmation;
        if (
          !props.active() ||
          !confirmation.hasPendingConfirmation ||
          !SigoShell.automationEnabled()
        ) {
          return null;
        }
        const confirmId = confirmation.confirmId;
        const title = confirmation.confirmTitle || "Confirm action";
        const resolve = (confirmed: boolean) => {
          void SigoAccount.resolveConfirmation(confirmId, confirmed);
        };
        return (
          <Dialog
            open
            closeOnEscape
            closeOnBackdropPress={false}
            role="alertdialog"
            accessibilityLabel={title}
            accessibilityDescription={confirmation.confirmMessage}
            testID="desktop-sensitive-action-dialog"
            onOpenChange={({ open }) => {
              if (!open) resolve(false);
            }}
          >
            <DialogBody
              title={title}
              titleTestID="desktop-sensitive-action-title"
              description={confirmation.confirmMessage}
              cancel={{
                testID: "desktop-sensitive-action-cancel",
                label: confirmation.confirmCancelLabel || "Cancel",
                onPress: () => resolve(false),
              }}
              action={{
                testID: "desktop-sensitive-action-confirm",
                label: confirmation.confirmLabel || "Confirm",
                ...(confirmation.confirmDestructive && { tone: "danger" }),
                onPress: () => resolve(true),
              }}
            />
          </Dialog>
        );
      }}
    </>
  );
}
