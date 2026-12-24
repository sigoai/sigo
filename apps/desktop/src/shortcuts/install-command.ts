import type { AlertDialogOptions } from "nsh/base";
import { type InstallCommandOutcome, SigoComputer } from "sigo-native";

import { showAlertDialog } from "../ui/index.ts";

const RESULT_COPY = {
  installed: {
    title: "Installed the sigo command",
    description: "Run sigo from a shell with ~/.local/bin on PATH.",
  },
  failed: {
    title: "Could not install the sigo command",
    description: "Check that ~/.local/bin is writable and has no other command named sigo.",
  },
} as const satisfies Record<InstallCommandOutcome, Partial<AlertDialogOptions>>;

/** The action of "Install sigo command". It ignores a click until the last result is dismissed. */
export function createInstallCommand(
  install: () => Promise<InstallCommandOutcome> = () => SigoComputer.installSigoCommand(),
  show: (options: AlertDialogOptions) => Promise<unknown> = showAlertDialog,
): () => Promise<void> {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      const outcome = await install().catch(() => "failed" as const);
      await show({
        ...RESULT_COPY[outcome],
        actions: [{ id: "ok", label: "OK", role: "cancel" }],
      });
    } finally {
      running = false;
    }
  };
}
