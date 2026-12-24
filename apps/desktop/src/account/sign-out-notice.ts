import { type Accessor, effect } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import { showAlertDialog } from "../ui/index.ts";

export function unreachedComputersMessage(unreached: readonly string[]): string {
  return `Could not reach ${unreached.join(", ")}. This computer can no longer connect, but it stays in the device list there until you remove it.`;
}

/**
 * Says once, after any kind of sign-out, which computers could not be told (ADR-0098).
 * Signing out can start in the sidebar, in Settings or on a Web page, so the window owns this.
 */
export function watchUnreachedComputers(account: Accessor<AccountSnapshot> | undefined): void {
  if (!account) return;
  let shown = "";
  effect(() => {
    const { unreachedComputers } = account();
    const next = unreachedComputers.join("\n");
    if (next === shown) return;
    shown = next;
    if (next === "") return;
    void showAlertDialog({
      title: "Signed out",
      description: unreachedComputersMessage(unreachedComputers),
      actions: [{ id: "ok", label: "OK", role: "cancel" }],
    })
      .then(() => SigoAccount.dismissUnreachedComputers())
      .catch(() => {
        // The notice stays in the snapshot and shows again with the next window.
      });
  });
}
