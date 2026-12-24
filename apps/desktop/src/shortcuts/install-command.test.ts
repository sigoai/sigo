import type { AlertDialogOptions, AlertDialogResult } from "nsh/base";
import { expect, test } from "nsh/test";
import type { InstallCommandOutcome } from "sigo-native";

import { createInstallCommand } from "./install-command.ts";

function alertRecorder() {
  const shown: (readonly [string | null | undefined, string | null | undefined])[] = [];
  const show = ({ title, description }: AlertDialogOptions): Promise<AlertDialogResult> => {
    shown.push([title, description]);
    return Promise.resolve({ action: "ok" });
  };
  return { shown, show };
}

const INSTALLED = [
  "Installed the sigo command",
  "Run sigo from a shell with ~/.local/bin on PATH.",
] as const;
const FAILED = [
  "Could not install the sigo command",
  "Check that ~/.local/bin is writable and has no other command named sigo.",
] as const;

test("each install result shows its own dialog", async () => {
  const { shown, show } = alertRecorder();
  await createInstallCommand(() => Promise.resolve("installed"), show)();
  await createInstallCommand(() => Promise.resolve("failed"), show)();
  await createInstallCommand(() => Promise.reject(new Error("no root")), show)();
  expect(shown).toEqual([INSTALLED, FAILED, FAILED]);
});

test("a second click is ignored until the first install ends", async () => {
  const { shown, show } = alertRecorder();
  const finish: ((outcome: InstallCommandOutcome) => void)[] = [];
  const install = createInstallCommand(
    () => new Promise<InstallCommandOutcome>((resolve) => finish.push(resolve)),
    show,
  );

  const first = install();
  await install();
  expect(finish.length).toBe(1);
  finish[0]?.("installed");
  await first;
  expect(shown).toEqual([INSTALLED]);

  const next = install();
  expect(finish.length).toBe(2);
  finish[1]?.("failed");
  await next;
  expect(shown).toEqual([INSTALLED, FAILED]);
});
