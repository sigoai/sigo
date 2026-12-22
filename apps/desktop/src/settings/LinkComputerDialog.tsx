import { signal } from "nsh";
import { SigoAccount } from "sigo-native";

import {
  Dialog,
  SettingsButton,
  SettingsDialogBody,
  SettingsField,
  SettingsInput,
  toast,
} from "../ui/index.ts";

/** Answers `sigo computer link --device-code` on a computer without a browser. macOS confirms. */
export function LinkComputerDialog(props: { readonly onClose: () => void }) {
  const code = signal("");
  const problem = signal("");
  const busy = signal(false);

  async function decide(approve: boolean) {
    const entered = code().trim();
    if (!entered) {
      problem.set("Enter the code that computer shows");
      return;
    }
    busy.set(true);
    problem.set("");
    try {
      await SigoAccount.approveDeviceCode(entered, approve);
      toast({ title: approve ? "Linked. It shows up in a moment" : "Denied", tone: "success" });
      props.onClose();
    } catch (error) {
      if (error instanceof Error && error.message.toLowerCase().includes("cancel")) return;
      problem.set("That code didn't work. Check it, or get a new one on that computer");
    } finally {
      busy.set(false);
    }
  }

  return (
    <Dialog
      open
      size="confirm"
      closeOnEscape
      accessibilityLabel="Link a computer with a code"
      testID="desk-settings-device-code-dialog"
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <SettingsDialogBody
        title="Link a computer with a code"
        description="For one without a browser. Run sigo computer link --device-code there."
        actions={
          <>
            <SettingsButton inset label="Cancel" onPress={() => props.onClose()} />
            <SettingsButton
              inset
              testID="desk-settings-device-code-decline"
              label="Deny"
              disabled={busy()}
              onPress={() => void decide(false)}
            />
            <SettingsButton
              testID="desk-settings-device-code-approve"
              variant="primary"
              label="Approve"
              disabled={busy()}
              onPress={() => void decide(true)}
            />
          </>
        }
      >
        <SettingsField tight label="Code" error={problem() || undefined}>
          <SettingsInput
            testID="desk-settings-device-code-input"
            autoFocus
            mono
            value={code()}
            placeholder="ABCD-2345"
            accessibilityLabel="Code"
            onChange={({ value }) => code.set(value)}
          />
        </SettingsField>
      </SettingsDialogBody>
    </Dialog>
  );
}
